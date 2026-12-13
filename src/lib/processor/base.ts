import { toString as describeSchedule } from 'cronstrue';
import { Temporal } from 'temporal-polyfill/full';
import type { FieldNode } from '@/types/lexer';
import type { FieldName, NormalizedSchedule, ScheduleFormat, TokenMap } from '@/types/schedule';
import { expandValues, parseExpression } from './expression';
import type { ScheduleParser } from './types';
import {
  BASIC_NODES,
  type FieldRule,
  type LastDayKind,
  validateToken,
  type WildcardKind,
} from './validator';

interface Field {
  allow?: ReadonlySet<FieldNode['type']>;
  aliases?: Record<string, number>;
  lastDayKinds?: ReadonlySet<LastDayKind>;
  max: number;
  maxOccurrence?: number;
  min: number;
  optional?: boolean;
  wildcardKinds?: ReadonlySet<WildcardKind>;
}

interface ConvertedExpression {
  value: string;
  tokens: TokenMap;
}

interface ScheduleParserOptions {
  fields: Partial<Record<FieldName, Field>>;
  fieldOrder: FieldName[];
  tokenizer: (expr: string) => TokenMap;
  convert: (tokens: TokenMap, raw: string, from: ScheduleFormat) => ConvertedExpression;
  macros?: Record<string, string>;
  isDoWZeroBased: boolean;
}

type DayMatcher = (year: number, month: number, day: number) => boolean;

interface CompiledDayField {
  matchers: DayMatcher[];
  hasSpecial: boolean;
}

/**
 * Check whether any matcher accepts a date.
 *
 * Mirrors `Array.prototype.some`, without allocating a callback per day: this
 * runs once per candidate day of every month scanned by the iterator.
 *
 * @param {DayMatcher[]} matchers Compiled matchers of a day field
 * @param {number} year Year of the date
 * @param {number} month Month of the date
 * @param {number} day Day of the date
 * @returns {boolean} `true` if at least one matcher accepts the date
 */
function matchesAny(matchers: DayMatcher[], year: number, month: number, day: number): boolean {
  for (const matcher of matchers) {
    if (matcher(year, month, day)) {
      return true;
    }
  }

  return false;
}

/**
 * Memoize a per-month computation.
 *
 * Day matchers are called for every day of a month, while the value they
 * compare against (`L`, `LW`, `nW`, `nL`, `n#k`, `L-n`) only changes per
 * month. The iterator walks months in order, so a single slot is enough.
 *
 * @param {(year: number, month: number) => number} compute Monthly computation
 * @returns {(year: number, month: number) => number} Memoized computation
 */
function monthly(
  compute: (year: number, month: number) => number,
): (year: number, month: number) => number {
  let cacheKey = Number.NaN;
  let cacheValue = 0;

  return (year, month) => {
    const key = year * 12 + month;

    if (key !== cacheKey) {
      cacheKey = key;
      cacheValue = compute(year, month);
    }

    return cacheValue;
  };
}

export const MonthToNumber = {
  apr: 4,
  aug: 8,
  dec: 12,
  feb: 2,
  jan: 1,
  jul: 7,
  jun: 6,
  mar: 3,
  may: 5,
  nov: 11,
  oct: 10,
  sep: 9,
};

export const ZeroBasedDayToNumber = {
  fri: 5,
  mon: 1,
  sat: 6,
  sun: 0,
  thu: 4,
  tue: 2,
  wed: 3,
};

export const OneBasedDayToNumber = {
  fri: 6,
  mon: 2,
  sat: 7,
  sun: 1,
  thu: 5,
  tue: 3,
  wed: 4,
};

/**
 * Day-of-week convention conversion.
 *
 * Dialects disagree on what day number 1 means, and `convert()` has to rewrite
 * a token when moving between them. Two conventions exist: zero-based (`0` is
 * Sunday, `7` is its synonym) and one-based (`1` is Sunday). Only conversion
 * needs this; validation and iteration work on the dialect's own numbering.
 */

const PART_PATTERN = /^(\d+)(?:-(\d+))?(?:\/(\d+))?$/;

interface Convention {
  /** Whether a range that crosses Sunday has to be spelled out as a list. */
  expandWrappedRange: boolean;
  /** Map a value of the source convention onto the target convention. */
  shift: (value: number) => number;
}

const TO_ONE_BASED: Convention = {
  // 0 (Sun) -> 1, ..., 6 (Sat) -> 7, and 7 (Sun) -> 1.
  expandWrappedRange: true,
  shift: value => (value === 7 ? 1 : value + 1),
};

const TO_ZERO_BASED: Convention = {
  // 1 (Sun) -> 0, ..., 7 (Sat) -> 6; 0 is already zero-based.
  expandWrappedRange: false,
  shift: value => (value === 0 ? 0 : value - 1),
};

/**
 * Rewrite a day-of-week token into the target convention.
 *
 * @param {string} token Day-of-week expression
 * @param {Convention} convention Target convention
 * @returns {string} The expression in the target convention
 */
function shiftDayOfWeek(token: string, convention: Convention): string {
  // `L`, `W` and `#` carry a day operand that must not be shifted, so the whole
  // token is left alone.
  if (token === '*' || /[LW#]/.test(token)) {
    return token;
  }

  if (token === '?') {
    return '*';
  }

  return token
    .split(',')
    .map(part => {
      // `*/n` selects the same weekdays in both conventions.
      if (part.startsWith('*/')) {
        return part;
      }

      const match = PART_PATTERN.exec(part);
      if (!match) {
        return part;
      }

      const [, from, to, step] = match;
      const start = convention.shift(Number(from));
      const end = to === undefined ? undefined : convention.shift(Number(to));

      // Shifting can flip a range (`6-7` -> `7-1`) where a range no longer
      // means the same days, so those are spelled out instead.
      if (convention.expandWrappedRange && end !== undefined && start > end) {
        const stride = step === undefined ? 1 : Number(step);
        const values: string[] = [];

        for (let value = Number(from); value <= Number(to); value += stride) {
          values.push(String(convention.shift(value)));
        }

        return values.join(',');
      }

      const suffix = step === undefined ? '' : `/${step}`;

      return `${start}${end === undefined ? '' : `-${end}`}${suffix}`;
    })
    .join(',');
}

/**
 * Shift a day-of-week expression from the zero-based to the one-based
 * convention.
 *
 * @param {string} token Day-of-week expression to convert
 * @returns {string} One-based day-of-week expression
 */
export function toOneBasedDayOfWeek(token: string): string {
  return shiftDayOfWeek(token, TO_ONE_BASED);
}

/**
 * Shift a day-of-week expression from the one-based to the zero-based
 * convention.
 *
 * @param {string} token Day-of-week expression to convert
 * @returns {string} Zero-based day-of-week expression
 */
export function toZeroBasedDayOfWeek(token: string): string {
  return shiftDayOfWeek(token, TO_ZERO_BASED);
}

export const UnixLikeMacros: Record<string, string> = {
  '@annually': '0 0 1 1 *',
  '@daily': '0 0 * * *',
  '@hourly': '0 * * * *',
  '@midnight': '0 0 * * *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@yearly': '0 0 1 1 *',
};

/**
 * A point in time, as plain numbers.
 *
 * The ticker carries this instead of a `Temporal` object because advancing a
 * `Temporal.PlainDateTime` costs two orders of magnitude more than incrementing
 * a number.
 */
export interface Position {
  day: number;
  hour: number;
  minute: number;
  month: number;
  /** Ignored, and reported as 0, when the domain has no `seconds`. */
  second: number;
  year: number;
}

/**
 * The laid-out domains a ticker ticks over.
 *
 * Every list must be ascending: the ticker advances each field with a binary
 * search for the next allowed value.
 */
export interface TickDomain {
  /**
   * Matching days of a month, ascending. `null` means every day of the month
   * matches, which lets the ticker skip the lookup entirely.
   */
  days: (year: number, month: number) => number[] | null;
  hours: number[];
  minutes: number[];
  months: number[];
  /** Omit to tick at minute granularity; the ticker then reports second 0. */
  seconds?: number[];
  /** Allowed years, ascending. Omit for an unconstrained year. */
  years?: number[];
}

/**
 * Length of a month and the weekday of its first day.
 */
interface MonthInfo {
  days: number;
  firstDow: number;
}

const CALENDAR_CYCLE_YEARS = 100;

const MONTH_CACHE_LIMIT = 4096;
const monthCache = new Map<number, MonthInfo>();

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

const aliasPatterns = new WeakMap<Record<string, number>, RegExp>();

/**
 * Get the substitution pattern of an alias table.
 *
 * @param {Record<string, number>} aliases Alias table of a field
 * @returns {RegExp} Global, case-insensitive alias pattern
 */
function aliasPattern(aliases: Record<string, number>): RegExp {
  const cached = aliasPatterns.get(aliases);

  if (cached) {
    return cached;
  }

  const pattern = new RegExp(`(${Object.keys(aliases).join('|')})`, 'gi');
  aliasPatterns.set(aliases, pattern);

  return pattern;
}

const DESCRIBE_CACHE_LIMIT = 256;
const describeCache = new Map<string, string>();

const RANGE_CACHE_LIMIT = 1024;
const rangeCache = new Map<string, number[]>();

/**
 * Describe an expression, reusing previous results.
 *
 * @param {string} value Normalized expression
 * @param {boolean} isZeroBased Whether day of week starts at 0
 * @returns {string} Human readable description
 */
function describe(value: string, isZeroBased: boolean): string {
  const key = `${isZeroBased ? 1 : 0}:${value}`;
  const cached = describeCache.get(key);

  if (cached !== undefined) {
    return cached;
  }

  const descriptor = describeSchedule(value, { dayOfWeekStartIndexZero: isZeroBased });

  if (describeCache.size >= DESCRIBE_CACHE_LIMIT) {
    const oldest = describeCache.keys().next().value;

    if (oldest !== undefined) {
      describeCache.delete(oldest);
    }
  }

  describeCache.set(key, descriptor);

  return descriptor;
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
 * Create a base schedule processor with specified rules for dialect.
 *
 * @param {Partial<Record<FieldName, number[]>>} ranges Allowed values per field
 * @param {CompiledDayField} dom Compiled date of month matchers
 * @param {CompiledDayField} dow Compiled weekday matchers
 * @param {boolean} isDomWild Whether the date of month is a wildcard
 * @param {boolean} isDowWild Whether the weekday is a wildcard
 * @returns {{ seek: (from: Position) => Temporal.PlainDateTime | null }} Ticker
 */
/**
 * Lay out the matching days of a cron day field.
 *
 * The matchers are the compiled `dayOfMonth` / `dayOfWeek` expressions; the
 * plan is cached for the month being scanned, since the ticker only walks
 * months forward.
 *
 * @param {CompiledDayField} dom Compiled date of month matchers
 * @param {CompiledDayField} dow Compiled weekday matchers
 * @param {boolean} isDomWild Whether the date of month is a wildcard
 * @param {boolean} isDowWild Whether the weekday is a wildcard
 * @returns {(year: number, month: number) => number[] | null} Day planner
 */
function createDayPlanner(
  dom: CompiledDayField,
  dow: CompiledDayField,
  isDomWild: boolean,
  isDowWild: boolean,
): (year: number, month: number) => number[] | null {
  // Both wildcards means every day matches, so no plan is needed at all.
  if (isDomWild && isDowWild) {
    return () => null;
  }

  return (year, month) => {
    const days: number[] = [];
    const last = daysInMonth(year, month);

    for (let day = 1; day <= last; day++) {
      const domMatch = matchesAny(dom.matchers, year, month, day);
      const dowMatch = matchesAny(dow.matchers, year, month, day);

      if (isDomWild || isDowWild ? domMatch && dowMatch : domMatch || dowMatch) {
        days.push(day);
      }
    }

    return days;
  };
}

/**
 * Create the ticker: the laid-out domains plus a position, no searching.
 *
 * `seek` snaps a position forward to the next matching instant. Each field is
 * advanced to the first allowed value at or after the requested one, and an
 * exhausted field carries into the field above it. One `Temporal` object is
 * built per returned instant, instead of one per step.
 *
 * @param {TickDomain} domain Laid-out domains to tick over
 * @returns {{ seek: (from: Position) => Temporal.PlainDateTime | null }} Ticker
 */
export function createProcessor(domain: TickDomain): {
  seek: (from: Position) => Temporal.PlainDateTime | null;
} {
  const { days: planMonth, hours, minutes, months, seconds, years } = domain;

  // The ticker only walks forward, so one slot is enough for the day plan.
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

        // Only dialects whose fields reach down to seconds need this step.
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

/**
 * Derive the validation rule of a field from its dialect definition.
 *
 * @param {Field} field Dialect definition of the field
 * @returns {FieldRule} Rule used to validate that field
 */
function toFieldRule(field: Field): FieldRule {
  return {
    allow: field.allow ?? BASIC_NODES,
    lastDayKinds: field.lastDayKinds,
    max: field.max,
    maxOccurrence: field.maxOccurrence,
    min: field.min,
    wildcardKinds: field.wildcardKinds,
  };
}

export function createScheduleParser({
  fields,
  fieldOrder,
  macros,
  tokenizer,
  convert,
  isDoWZeroBased,
}: ScheduleParserOptions) {
  const rules: Partial<Record<FieldName, FieldRule>> = {};
  for (const [name, field] of Object.entries(fields)) {
    rules[name as FieldName] = toFieldRule(field);
  }

  return {
    applyAliases(tokens: TokenMap): TokenMap {
      const out: TokenMap = {};
      for (const [name, v] of Object.entries(tokens)) {
        if (!v || typeof v.value !== 'string') {
          continue;
        }

        const def = fields[name as keyof typeof fields];
        if (!def?.aliases) {
          out[name as FieldName] = v;
          continue;
        }

        const aliases = def.aliases;
        const newValue = v.value.replace(aliasPattern(aliases), m =>
          String(aliases[m.toLowerCase() as keyof typeof aliases]),
        );

        out[name as FieldName] = {
          position: [v.position[0], v.position[0] + newValue.length],
          value: newValue,
        };
      }

      return out;
    },

    /**
     * Collapse redundant CRON expressions into most compact form, usually
     * related with numeric range and wildcards.
     *
     * Used during normalization phase.
     *
     * @param {string} token Token to be collapsed
     * @param {Field} field Field rules that should be used when collapsing.
     * @returns {string} A more compact form of the token
     */
    collapseExpressions(token: string, field: Field): string {
      const { max, min } = field;
      const aliases = 'aliases' in field ? field.aliases : undefined;

      let t = token;

      // names -> numbers
      if (aliases) {
        t = t.replace(aliasPattern(aliases), m =>
          String(aliases[m.toLowerCase() as keyof typeof aliases]),
        );
      }

      if (t === '?') {
        return '?';
      }

      // token -> value set
      const hasStep = t.includes('/');
      let values: number[];
      try {
        values = this.getNumericRange(t, min, max);
      } catch {
        return t;
      }

      if (values.length === max - min + 1) {
        return '*';
      }

      if (hasStep) {
        return t;
      }

      // Find shortest equivalent form
      const parts: string[] = [];
      for (let i = 0; i < values.length; ) {
        let j = i;
        while (j + 1 < values.length && values[j + 1] === values[j] + 1) {
          j++;
        }

        if (j - i >= 2) {
          parts.push(`${values[i]}-${values[j]}`);
        } else {
          for (let k = i; k <= j; k++) {
            parts.push(String(values[k]));
          }
        }

        i = j + 1;
      }

      return parts.join(',');
    },

    /**
     * Perform compilation to day of month / week for easier comparison
     *
     * @param {string} token Expression to validate
     * @param {string} field Field of interest, may be `dom` or `dow`
     * @returns {CompiledDayField} A 'compiled' day field that will be used
     * for later iteration
     */
    compileDayField(token: string, field: 'dom' | 'dow'): CompiledDayField {
      if (!/[LW#]/.test(token)) {
        const values = this.getNumericRange(
          token,
          field === 'dom' ? 1 : 0,
          field === 'dom' ? 31 : 7,
        );

        // 0 and 7 are both Sunday
        const set = new Set(field === 'dow' ? values.map(d => this.toTemporalDow(d)) : values);
        const isNumeric = (y: number, m: number, d: number) => {
          if (field === 'dom') {
            return set.has(d);
          }

          return set.has(this.dayOfWeek(y, m, d));
        };

        return { hasSpecial: false, matchers: [isNumeric] };
      }

      const compileDOM = this.compileDOMToken.bind(this);
      const compileDOW = this.compileDOWToken.bind(this);
      const getNumericRange = this.getNumericRange;
      const dayOfWeekFn = this.dayOfWeek;
      const toTemporalDow = this.toTemporalDow.bind(this);
      const compileOne = field === 'dom' ? compileDOM : compileDOW;
      const parts = token.split(',');
      const matchers: DayMatcher[] = [];

      for (const part of parts) {
        const special = compileOne(part);
        if (special) {
          matchers.push(special);
          continue;
        }

        const values = getNumericRange(part, field === 'dom' ? 1 : 0, field === 'dom' ? 31 : 7);
        // 0 and 7 are both Sunday
        const set = new Set(field === 'dow' ? values.map(d => toTemporalDow(d)) : values);
        const isNumeric = (y: number, m: number, d: number) => {
          if (field === 'dom') {
            return set.has(d);
          }

          return set.has(dayOfWeekFn(y, m, d));
        };

        matchers.push(isNumeric);
      }

      return { hasSpecial: true, matchers };
    },

    /**
     * Compile Date expression to create date matching utilities.
     *
     * @param {string} expr Date of Month expression
     * @returns A `DayMatcher` object if the expression is not a wildcard.
     * `null` otherwise.
     */
    compileDOMToken(expr: string): DayMatcher | null {
      const lastWeekdayOfMonth = this.lastWeekdayOfMonth.bind(this);
      const nearestWeekdayToDay = this.nearestWeekdayToDay.bind(this);

      if (expr === 'L') {
        const lastDay = monthly(daysInMonth);

        return (y, m, d) => d === lastDay(y, m);
      }

      if (expr === 'LW') {
        const lastWeekday = monthly(lastWeekdayOfMonth);

        return (y, m, d) => d === lastWeekday(y, m);
      }

      const w = /^(\d+)W$/.exec(expr);
      if (w) {
        const target = Number(w[1]);
        const nearest = monthly((y, m) => nearestWeekdayToDay(y, m, target));

        return (y, m, d) => d === nearest(y, m);
      }

      const lx = /^L-(\d+)$/.exec(expr);
      if (lx) {
        const n = Number(lx[1]);
        const target = monthly((y, m) => daysInMonth(y, m) - n);

        return (y, m, d) => {
          const day = target(y, m);

          return d === day && day >= 1;
        };
      }

      return null;
    },

    /**
     * Compile Weekday expression to create date matching utilities.
     *
     * @param {string} token Weekday expression
     * @returns A `DayMatcher` object if the expression is not a wildcard.
     * `null` otherwise.
     */
    compileDOWToken(token: string): DayMatcher | null {
      // 1=Mon..7=Sun
      const dayOfWeek = this.dayOfWeek.bind(this);
      const lastDayOfWeekInMonth = this.lastDayOfWeekInMonth.bind(this);
      const nearestWeekdayToDay = this.nearestWeekdayToDay.bind(this);
      const nthDayOfWeekInMonth = this.nthDayOfWeekInMonth.bind(this);

      if (token === 'L') {
        return (y, m, d) => dayOfWeek(y, m, d) === 6;
      }
      const l = /^(\d+)L$/.exec(token);
      if (l) {
        const dow = this.toTemporalDow(Number(l[1]));
        const lastDow = monthly((y, m) => lastDayOfWeekInMonth(y, m, dow));

        return (y, m, d) => d === lastDow(y, m);
      }
      const w = /^(\d+)W$/.exec(token);
      if (w) {
        const target = Number(w[1]);
        const nearest = monthly((y, m) => nearestWeekdayToDay(y, m, target));

        return (y, m, d) => d === nearest(y, m);
      }
      const hash = /^(\d+)#(\d+)$/.exec(token);
      if (hash) {
        const dow = this.toTemporalDow(Number(hash[1]));
        const n = Number(hash[2]);
        const nth = monthly((y, m) => nthDayOfWeekInMonth(y, m, dow, n) ?? -1);

        return (y, m, d) => d === nth(y, m);
      }

      // L-x
      const lx = /^L-(\d+)$/.exec(token);
      if (lx) {
        const n = Number(lx[1]);
        let dow = 6 - n;
        while (dow <= 0) {
          dow += 7;
        }

        return (y, m, d) => dayOfWeek(y, m, d) === dow;
      }

      return null;
    },
    convert,

    /**
     * Get the weekday of current date
     *
     * @param {number} year Current year
     * @param {number} month Current month
     * @param {number} day Current date
     * @returns {number} Numeric weekday representation
     */
    dayOfWeek(year: number, month: number, day: number): number {
      return weekdayOf(year, month, day);
    },

    /**
     * Get possible numerical range from a schedule token.
     *
     * Do note that this function doesn't check if the token is valid or not, it just assumes that
     * it's valid. If it's somehow invalid, it will throw an Error object with _unfriendly_ message.
     *
     * @param {string} token Expression token
     * @param {number} min Numeric lower bound of the token
     * @param {number} max Numeric upper bound of the token
     * @returns {number[]} Valid numerical range of the token
     */
    getNumericRange(token: string, min: number, max: number): number[] {
      const key = `${min}:${max}:${token}`;
      const cached = rangeCache.get(key);

      if (cached) {
        return cached;
      }

      const node = parseExpression(token);
      const values = node ? expandValues(node, { max, min }) : undefined;

      if (!values) {
        throw new Error('Schedule expression is not valid!');
      }

      if (rangeCache.size >= RANGE_CACHE_LIMIT) {
        const oldest = rangeCache.keys().next().value;

        if (oldest !== undefined) {
          rangeCache.delete(oldest);
        }
      }

      // Shared across callers: treat the returned values as read-only.
      rangeCache.set(key, values);

      return values;
    },

    /**
     * Checks whether the provided expression is already normalized or not.
     *
     * @param {string} expr Expression to check
     * @returns A boolean
     */
    isNormal(expr: string): boolean {
      return this.normalize(expr).value === expr;
    },

    /**
     * Create a date time generator for the current expression.
     *
     * @param {string} expr Schedule expression
     * @param {Temporal.PlainDateTime} start Starting date time
     * @returns {Generator<Temporal.PlainDateTime, unknown, unknown>} Generator object that yields
     * `Temporal.PlainDateTime` object
     */
    *iterate(
      expr: string,
      start: Temporal.PlainDateTime,
    ): Generator<Temporal.PlainDateTime, unknown, unknown> {
      const tokens = this.applyAliases(tokenizer(expr));
      const present = (n: FieldName) => tokens[n] !== undefined;

      if (Object.keys(tokens).length === 0) {
        return undefined;
      }

      const ranges: Partial<Record<FieldName, number[]>> = {};
      for (const name of fieldOrder) {
        const value = tokens[name]?.value;
        if (value === undefined) {
          continue;
        }

        if ((name === 'dayOfMonth' || name === 'dayOfWeek') && /[LW#]/.test(value)) {
          continue;
        }

        const def = fields[name];
        if (!def) {
          continue;
        }

        ranges[name] = this.getNumericRange(value, def.min, def.max);
      }

      const domCompiled = this.compileDayField(tokens.dayOfMonth?.value ?? '', 'dom');
      const dowCompiled = this.compileDayField(tokens.dayOfWeek?.value ?? '', 'dow');

      const isDomWild = ['*', '?'].includes(tokens.dayOfMonth?.value ?? '');
      const isDowWild = ['*', '?'].includes(tokens.dayOfWeek?.value ?? '');

      const hasSeconds = present('second');

      const base = start.with({
        microsecond: 0,
        millisecond: 0,
        nanosecond: 0,
        second: 0,
      });

      if (!ranges.month || !ranges.hour || !ranges.minute) {
        return;
      }

      const ticker = createProcessor({
        days: createDayPlanner(domCompiled, dowCompiled, isDomWild, isDowWild),
        hours: ranges.hour,
        minutes: ranges.minute,
        months: ranges.month,
        years: ranges.year,
      });

      // The generator yields instants strictly after `start`.
      let cursor: Position = {
        day: base.day,
        hour: base.hour,
        minute: hasSeconds ? base.minute : base.minute + 1,
        month: base.month,
        second: 0,
        year: base.year,
      };

      while (true) {
        const matched = ticker.seek(cursor);

        if (matched === null) {
          return;
        }

        if (hasSeconds && ranges.second) {
          // Only the first matched minute can contain instants at or before
          // `base`; every later minute is already past it.
          const pastBase = Temporal.PlainDateTime.compare(matched, base) > 0;
          const { day, hour, minute, month, year } = matched;

          for (const sec of ranges.second) {
            if (
              !pastBase &&
              Temporal.PlainDateTime.compare(matched.with({ second: sec }), base) <= 0
            ) {
              continue;
            }

            yield new Temporal.PlainDateTime(year, month, day, hour, minute, sec);
          }
        } else {
          yield matched;
        }

        cursor = {
          day: matched.day,
          hour: matched.hour,
          minute: matched.minute + 1,
          month: matched.month,
          // Seconds are enumerated by the caller, the ticker ticks by minute.
          second: 0,
          year: matched.year,
        };
      }
    },

    /**
     * Find the the specified last day of week of the current month (e.g: last friday of the month)
     *
     * @param {number} year Current year
     * @param {number} month Current month
     * @param {number} dow Weekday numeric representation
     * @returns {number} Numeric representation of specified last day of week of the current month
     */
    lastDayOfWeekInMonth(year: number, month: number, dow: number): number {
      const { days } = monthInfo(year, month);
      const offset = (weekdayOf(year, month, days) - dow + 7) % 7;

      return days - offset;
    },

    /**
     * Get the last weekday of the month
     *
     * @param {number} year Current year
     * @param {number} month Current month
     * @returns {number} Numeric representation of last weekday of the month
     */
    lastWeekdayOfMonth(year: number, month: number): number {
      const last = daysInMonth(year, month);
      const dow = this.dayOfWeek(year, month, last);
      if (dow === 6) {
        return last - 1;
      }
      if (dow === 7) {
        return last - 2;
      }

      return last;
    },

    /**
     * Get the nearest weekday from a day.
     *
     * @param {number} year Current year
     * @param {number} month Current month
     * @param {number} target Numeric representation of the day
     * @returns {number} Numeric representation of nearest weekday
     */
    nearestWeekdayToDay(year: number, month: number, target: number): number {
      const day = Math.min(target, daysInMonth(year, month));
      const dow = this.dayOfWeek(year, month, day);
      if (dow === 6) {
        // Saturday -> Friday
        return day === 1 ? 3 : day - 1;
      }
      if (dow === 7) {
        // Sunday -> Monday
        const last = daysInMonth(year, month);
        return day === last ? day - 2 : day + 1;
      }
      return day;
    },

    /**
     * Perform a normalization on the current expression.
     *
     * A normalization is a process that:
     *   1. Removes extratenous whitespaces
     *   2. Replaces day / month alias with numerical values
     *   3. Simplify range operations
     *
     * @param {string} expr Expression to normalize
     * @returns {string} Normalized expression
     */
    normalize(expr: string): NormalizedSchedule {
      if (macros && expr.trim() in macros) {
        return {
          tokens: tokenizer(macros[expr.trim()]),
          value: macros[expr.trim()],
        };
      }

      const tokens = tokenizer(expr.trim());
      const normalizedTokens: TokenMap = {};

      const collapsed: string[] = [];
      for (const name of fieldOrder) {
        const fieldName = name as FieldName;

        if (tokens[fieldName] && fields[fieldName]) {
          const endResult = this.collapseExpressions(tokens[fieldName].value, fields[fieldName]);
          const startPos = tokens[fieldName].position[0];

          collapsed.push(endResult);
          normalizedTokens[fieldName] = {
            position: [startPos, startPos + endResult.length],
            value: endResult,
          };
        }
      }

      return {
        tokens: normalizedTokens,
        value: collapsed.filter(Boolean).join(' '),
      };
    },

    /**
     * Get nth weekday of the month.
     *
     * @param {number} year Current year
     * @param {number} month Current month
     * @param {number} dow Current weekday
     * @param {number} n xth day to get
     * @returns {number | null} A number representing weekday. in Temporal
     * value instead of Date
     */
    nthDayOfWeekInMonth(year: number, month: number, dow: number, n: number): number | null {
      const { days, firstDow } = monthInfo(year, month);
      const day = 1 + ((dow - firstDow + 7) % 7) + (n - 1) * 7;

      return day <= days ? day : null;
    },

    process(expr: string): ReturnType<ScheduleParser['process']> {
      const trimmedExpr = expr.trim();

      // handle macro validation
      if (trimmedExpr.startsWith('@') && macros) {
        // it's complete
        if (trimmedExpr in macros) {
          const normalized = this.normalize(expr);

          return {
            descriptor: describe(normalized.value, isDoWZeroBased),
            generator: this.iterate(macros[trimmedExpr], Temporal.Now.plainDateTimeISO()),
            normal: false,
            status: 'valid',
            tokens: tokenizer(macros[trimmedExpr]),
          };
        }

        let mightBeValid = false;
        for (const macro of Object.keys(macros)) {
          if (macro.startsWith(expr)) {
            mightBeValid = true;
            break;
          }
        }

        if (!mightBeValid) {
          return {
            error: [],
            normal: true, // do not attempt to normalize
            status: 'invalid',
            tokens: {},
          };
        }

        return {
          error: [],
          normal: true, // do not attempt to normalize
          status: 'incomplete',
          tokens: {},
        };
      }

      // use non-trimmed version when tokenizing for UI!
      const tokens = tokenizer(expr);
      const normalizedTokens = this.applyAliases(tokenizer(trimmedExpr));
      const error: FieldName[] = [];

      for (const [token, v] of Object.entries(normalizedTokens)) {
        const fieldName = token as FieldName;
        const rule = rules[fieldName];

        if (!rule) {
          continue;
        }

        if (validateToken(fieldName, v.value, rule).length > 0) {
          error.push(fieldName);
        }
      }

      if (error.length > 0) {
        return {
          error,
          normal: this.isNormal(trimmedExpr),
          status: 'invalid',
          tokens,
        };
      }

      const availableTokens = Object.keys(normalizedTokens).length;
      const requiredFields = Object.entries(fields).filter(f => !f[1].optional).length;

      if (availableTokens < requiredFields) {
        return {
          error: [],
          normal: this.isNormal(trimmedExpr),
          status: 'incomplete',
          tokens,
        };
      }

      const rawTokens = trimmedExpr.split(/\s+/).filter(Boolean).length;

      if (rawTokens > fieldOrder.length) {
        return {
          error: [],
          normal: this.isNormal(trimmedExpr),
          status: 'invalid',
          tokens,
        };
      }

      // Normalize once: both the `normal` flag and the descriptor need it, and
      // it is the most expensive step after `cronstrue`.
      const normalized = this.normalize(trimmedExpr);
      const normal = normalized.value === trimmedExpr;

      try {
        return {
          descriptor: describe(normalized.value, isDoWZeroBased),
          generator: this.iterate(trimmedExpr, Temporal.Now.plainDateTimeISO()),
          normal,
          status: 'valid',
          tokens,
        };
        // handle cronstrue error
      } catch {
        return {
          error: [],
          normal,
          status: 'invalid',
          tokens,
        };
      }
    },

    /**
     * Map a day-of-week value from the parser's own convention onto
     * `Temporal`'s convention
     *
     * @param {number} value Day-of-week value in the parser's convention
     * @returns {number} Equivalent value in Temporal's convention
     */
    toTemporalDow(value: number): number {
      const zeroBased = isDoWZeroBased ? value : value === 1 || value === 0 ? 0 : value - 1;

      return zeroBased === 0 ? 7 : zeroBased;
    },
  };
}
