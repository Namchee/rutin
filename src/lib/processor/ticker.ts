/**
 * The ticker, a.k.a the odometer inspired logic
 */

import { Temporal } from 'temporal-polyfill/full';

const CALENDAR_CYCLE_YEARS = 100;

const MONTH_CACHE_LIMIT = 1024;
const monthCache = new Map<number, MonthInfo>();

/**
 * A point in time, as plain numbers.
 */
export interface Position {
  day: number;
  hour: number;
  minute: number;
  month: number;
  second: number;
  year: number;
}

/**
 * Definitely not odometer...
 */
export interface TickMeter {
  days: (year: number, month: number) => number[] | null;
  hours: number[];
  minutes: number[];
  months: number[];
  seconds?: number[];
  years?: number[];
}

/**
 * Length of a month and the weekday of its first day.
 */
interface MonthInfo {
  days: number;
  firstDow: number;
}

interface Ticker {
  seek: (from: Position) => Temporal.PlainDateTime | null;
}

/**
 * Get cached facts about a month.
 *
 * @param {number} year Year of the month
 * @param {number} month Month, 1-indexed
 * @returns {MonthInfo} Length of the month and the weekday of day 1
 */
function monthInfo(year: number, month: number): MonthInfo {
  const key = year * 12 + month;
  const cached = monthCache.get(key);

  if (cached) {
    return cached;
  }

  const first = Temporal.PlainDate.from({ day: 1, month, year });
  const info: MonthInfo = { days: first.daysInMonth, firstDow: first.dayOfWeek };

  if (monthCache.size >= MONTH_CACHE_LIMIT) {
    const oldest = monthCache.keys().next().value;

    if (oldest !== undefined) {
      monthCache.delete(oldest);
    }
  }

  monthCache.set(key, info);

  return info;
}

/**
 * Get the ISO weekday of a date without constructing a `Temporal` object.
 *
 * @param {number} year Year of the date
 * @param {number} month Month of the date
 * @param {number} day Day of the date
 * @returns {number} Numeric weekday representation, 1 = Monday
 */
export function weekdayOf(year: number, month: number, day: number): number {
  return ((monthInfo(year, month).firstDow - 1 + day - 1) % 7) + 1;
}

/**
 * Get number of days in a certain month
 *
 * @param {number} year Current year
 * @param {number} month Current month
 * @returns {number} Number of day in that month
 */
export function daysInMonth(year: number, month: number): number {
  return monthInfo(year, month).days;
}

/**
 * Find the first value that is greater than or equal to a target.
 *
 * @param {number[]} values Sorted, de-duplicated values of a field
 * @param {number} target Lower bound to satisfy
 * @returns {number} Index of the first such value, or `-1` when none fits
 */
function lowerBound(values: number[], target: number): number {
  let low = 0;
  let high = values.length;

  while (low < high) {
    const mid = (low + high) >>> 1;

    if (values[mid] < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low < values.length ? low : -1;
}

/**
 * Create the ticker with the odometer, but without the positioning
 *
 * @param {TickMeter} meter Current 'odometer' state
 * @returns {Ticker} Ticker instnace
 */
export function createTicker(meter: TickMeter): Ticker {
  const { days: planMonth, hours, minutes, months, seconds, years } = meter;

  // The ticker only walks forward
  let planKey = Number.NaN;
  let plan: number[] | null = null;

  function planDays(year: number, month: number): number[] | null {
    const key = year * 12 + month;

    if (key !== planKey) {
      planKey = key;
      plan = planMonth(year, month);
    }

    return plan;
  }

  return {
    seek(from: Position): Temporal.PlainDateTime | null {
      let { day, hour, minute, month, second, year } = from;

      while (true) {
        if (!years && year - from.year > CALENDAR_CYCLE_YEARS) {
          return null;
        }

        if (years) {
          const yearIdx = lowerBound(years, year);

          if (yearIdx === -1) {
            return null;
          }

          if (years[yearIdx] !== year) {
            year = years[yearIdx];
            month = 1;
            day = 1;
            hour = 0;
            minute = 0;
            second = 0;

            continue;
          }
        }

        if (month > 12) {
          year += 1;
          month = 1;
          day = 1;
          hour = 0;
          minute = 0;
          second = 0;

          continue;
        }

        const monthIdx = lowerBound(months, month);

        if (monthIdx === -1) {
          year += 1;
          month = 1;
          day = 1;
          hour = 0;
          minute = 0;
          second = 0;

          continue;
        }

        if (months[monthIdx] !== month) {
          month = months[monthIdx];
          day = 1;
          hour = 0;
          minute = 0;
          second = 0;
        }

        // `null` means every day of the month matches.
        const days = planDays(year, month);

        if (days === null) {
          if (day > daysInMonth(year, month)) {
            month += 1;
            day = 1;
            hour = 0;
            minute = 0;
            second = 0;

            continue;
          }
        } else {
          const dayIdx = lowerBound(days, day);

          if (dayIdx === -1) {
            month += 1;
            day = 1;
            hour = 0;
            minute = 0;
            second = 0;

            continue;
          }

          if (days[dayIdx] !== day) {
            day = days[dayIdx];
            hour = 0;
            minute = 0;
            second = 0;
          }
        }

        const hourIdx = lowerBound(hours, hour);

        if (hourIdx === -1) {
          day += 1;
          hour = 0;
          minute = 0;
          second = 0;

          continue;
        }

        if (hours[hourIdx] !== hour) {
          hour = hours[hourIdx];
          minute = 0;
          second = 0;
        }

        const minuteIdx = lowerBound(minutes, minute);

        if (minuteIdx === -1) {
          hour += 1;
          minute = 0;
          second = 0;

          continue;
        }

        if (minutes[minuteIdx] !== minute) {
          minute = minutes[minuteIdx];
          second = 0;
        }

        // Only if the dialect supports second
        if (seconds) {
          const secondIdx = lowerBound(seconds, second);

          if (secondIdx === -1) {
            minute += 1;
            second = 0;

            continue;
          }

          second = seconds[secondIdx];
        }

        return new Temporal.PlainDateTime(
          year,
          month,
          day,
          hour,
          minutes[minuteIdx],
          seconds ? second : 0,
        );
      }
    },
  };
}
