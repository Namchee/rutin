import { Temporal } from 'temporal-polyfill/full';
import { describe, expect, it } from 'vitest';

import { createTicker, daysInMonth, type Position, type TickMeter, weekdayOf } from './ticker';

const NO_DAYS = { days: () => null };

function position(iso: string): Position {
  const at = Temporal.PlainDateTime.from(iso);

  return {
    day: at.day,
    hour: at.hour,
    minute: at.minute,
    month: at.month,
    second: at.second,
    year: at.year,
  };
}

function seek(domain: TickMeter, from: string): string | null {
  const found = createTicker(domain).seek(position(from));

  return found === null ? null : found.toString();
}

function after(at: string): Position {
  const cursor = position(at);
  cursor.minute += 1;

  return cursor;
}

describe('daysInMonth', () => {
  it('returns 28 days for February of a common year', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
  });

  it('returns 29 days for February of a leap year', () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2000, 2)).toBe(29);
  });

  it('treats centuries as common years unless divisible by 400', () => {
    expect(daysInMonth(1900, 2)).toBe(28);
    expect(daysInMonth(2100, 2)).toBe(28);
    expect(daysInMonth(2000, 2)).toBe(29);
  });

  it('returns the length of 30 and 31 day months', () => {
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 6)).toBe(30);
    expect(daysInMonth(2026, 9)).toBe(30);
    expect(daysInMonth(2026, 11)).toBe(30);
    expect(daysInMonth(2026, 1)).toBe(31);
    expect(daysInMonth(2026, 3)).toBe(31);
    expect(daysInMonth(2026, 12)).toBe(31);
  });
});

describe('weekdayOf', () => {
  it('returns 1 for Monday through 7 for Sunday', () => {
    // 2026-07-01 is a Wednesday.
    expect(weekdayOf(2026, 7, 1)).toBe(3);
    expect(weekdayOf(2026, 7, 5)).toBe(7);
    expect(weekdayOf(2026, 7, 6)).toBe(1);
  });

  it('agrees with Temporal across month and year boundaries', () => {
    for (const [year, month] of [
      [2026, 2],
      [2026, 3],
      [2024, 2],
      [1999, 12],
      [2000, 1],
      [2100, 3],
    ]) {
      for (let day = 1; day <= daysInMonth(year, month); day++) {
        const expected = Temporal.PlainDate.from({ day, month, year }).dayOfWeek;

        expect(weekdayOf(year, month, day)).toBe(expected);
      }
    }
  });
});

describe('createTicker: field domains', () => {
  it('seeks forward within the minute domain', () => {
    const domain = { ...NO_DAYS, hours: [9], minutes: [0, 15, 30, 45], months: [7] };

    expect(seek(domain, '2026-07-01T09:00:00')).toBe('2026-07-01T09:00:00');
    expect(seek(domain, '2026-07-01T09:01:00')).toBe('2026-07-01T09:15:00');
    expect(seek(domain, '2026-07-01T09:31:00')).toBe('2026-07-01T09:45:00');
  });

  it('carries into the next allowed hour', () => {
    const domain = { ...NO_DAYS, hours: [9, 17], minutes: [0], months: [7] };

    expect(seek(domain, '2026-07-01T09:30:00')).toBe('2026-07-01T17:00:00');
  });

  it('carries into the next allowed day', () => {
    const domain = { ...NO_DAYS, days: () => [1, 15], hours: [0], minutes: [0], months: [7] };

    expect(seek(domain, '2026-07-02T00:00:00')).toBe('2026-07-15T00:00:00');
  });

  it('treats every day as matching when the plan is null', () => {
    const domain = { ...NO_DAYS, hours: [0], minutes: [0], months: [1, 2] };

    expect(seek(domain, '2026-01-31T01:00:00')).toBe('2026-02-01T00:00:00');
  });

  it('carries into the next allowed month', () => {
    const domain = { ...NO_DAYS, hours: [0], minutes: [0], months: [2] };

    expect(seek(domain, '2026-03-01T00:00:00')).toBe('2027-02-01T00:00:00');
  });

  it('skips months whose plan is empty', () => {
    const domain = {
      ...NO_DAYS,
      // Only ever matches day 31, so six months of the year are empty.
      days: (year: number, month: number) => (daysInMonth(year, month) === 31 ? [31] : []),
      hours: [0],
      minutes: [0],
      months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    };

    expect(seek(domain, '2026-02-01T00:00:00')).toBe('2026-03-31T00:00:00');
  });

  it('snaps to the next allowed year and stops when the list is exhausted', () => {
    const domain = { ...NO_DAYS, hours: [0], minutes: [0], months: [1], years: [2027, 2029] };

    expect(seek(domain, '2026-06-15T00:00:00')).toBe('2027-01-01T00:00:00');
    expect(seek(domain, '2028-06-15T00:00:00')).toBe('2029-01-01T00:00:00');
    expect(seek(domain, '2030-06-15T00:00:00')).toBeNull();
  });

  it('snaps to the next allowed second when a seconds domain is given', () => {
    const domain = { ...NO_DAYS, hours: [12], minutes: [0, 1], months: [7], seconds: [0, 30] };

    expect(seek(domain, '2026-07-01T12:00:10')).toBe('2026-07-01T12:00:30');
    expect(seek(domain, '2026-07-01T12:00:31')).toBe('2026-07-01T12:01:00');
    expect(seek(domain, '2026-07-01T12:01:31')).toBe('2026-07-02T12:00:00');
    expect(seek(domain, '2026-07-01T11:59:00')).toBe('2026-07-01T12:00:00');
  });

  it('reports second 0 when there is no seconds domain', () => {
    const domain = { ...NO_DAYS, hours: [12], minutes: [0], months: [7] };

    expect(seek(domain, '2026-07-01T12:00:45')).toBe('2026-07-01T12:00:00');
  });

  it('advances correctly when the caller steps one minute at a time', () => {
    const domain = { ...NO_DAYS, hours: [9], minutes: [0, 30], months: [7] };
    const ticker = createTicker(domain);
    const found: string[] = [];
    let cursor = position('2026-07-01T09:00:00');

    for (let i = 0; i < 3; i++) {
      const next = ticker.seek(cursor);

      if (next === null) {
        break;
      }

      found.push(next.toString());
      cursor = after(next.toString());
    }

    expect(found).toEqual(['2026-07-01T09:00:00', '2026-07-01T09:30:00', '2026-07-02T09:00:00']);
  });
});

describe('createTicker', () => {
  it('gives up on a date the calendar never produces', () => {
    const domain = {
      days: (year: number, month: number) =>
        month === 2 && daysInMonth(year, month) >= 30 ? [30] : [],
      hours: [0],
      minutes: [0],
      months: [2],
    };

    expect(seek(domain, '2026-01-01T00:00:00')).toBeNull();
  });

  it('gives up when every month plan is empty', () => {
    const domain = { days: () => [], hours: [0], minutes: [0], months: [1] };

    expect(seek(domain, '2026-01-01T00:00:00')).toBeNull();
  });

  it('keeps searching past one calendar cycle for a satisfiable schedule', () => {
    const domain = {
      days: (year: number, month: number) =>
        month === 2 && daysInMonth(year, month) === 29 ? [29] : [],
      hours: [0],
      minutes: [0],
      months: [2],
    };

    expect(seek(domain, '2026-03-01T00:00:00')).toBe('2028-02-29T00:00:00');
  });
});

describe('createTicker', () => {
  const domain = {
    days: (year: number, month: number) => (daysInMonth(year, month) === 31 ? [1, 31] : [1]),
    hours: [9, 10],
    minutes: [0, 30],
    months: [2, 3],
  };

  it('produces the same sequence as checking every minute', () => {
    const ticker = createTicker(domain);
    const start = Temporal.PlainDateTime.from('2026-01-01T00:00:00');

    // Brute force: walk minute by minute over two years.
    const expected: string[] = [];
    for (let at = start; expected.length < 16; at = at.add({ minutes: 1 })) {
      const days = domain.days(at.year, at.month);
      const matches =
        domain.months.includes(at.month) &&
        days.includes(at.day) &&
        domain.hours.includes(at.hour) &&
        domain.minutes.includes(at.minute);

      if (matches) {
        expected.push(at.toString());
      }
    }

    const found: string[] = [];
    let cursor: Position = {
      day: start.day,
      hour: start.hour,
      minute: start.minute,
      month: start.month,
      second: start.second,
      year: start.year,
    };

    while (found.length < 16) {
      const next = ticker.seek(cursor);

      if (next === null) {
        break;
      }

      found.push(next.toString());
      cursor = after(next.toString());
    }

    expect(found).toEqual(expected);
  });
});
