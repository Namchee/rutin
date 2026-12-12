import { toString as describeSchedule } from 'cronstrue';
import { Temporal } from 'temporal-polyfill/full';
import type { FieldNode } from '@/types/lexer';
import type { FieldName, NormalizedSchedule, ScheduleFormat, TokenMap } from '@/types/schedule';
import { expandValues } from '../v2/expand';
import { parseExpression } from '../v2/parser';
import {
  BASIC_NODES,
  type FieldRule,
  type LastDayKind,
  validateToken,
  type WildcardKind,
} from '../v2/validator';
import type { ScheduleParser } from './types';

interface Field {
  /** Node kinds this field accepts. Defaults to plain arithmetic and `*`. */
  allow?: ReadonlySet<FieldNode['type']>;
  aliases?: Record<string, number>;
  /** `lastDay` variants this field accepts. Defaults to both. */
  lastDayKinds?: ReadonlySet<LastDayKind>;
  max: number;
  /** Highest legal `n` in `dow#n`. */
  maxOccurrence?: number;
  min: number;
  optional?: boolean;
  /** Wildcard variants this field accepts. Defaults to `*` only. */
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
 * Length of a month and the weekday of its first day.
 */
interface MonthInfo {
  days: number;
  firstDow: number;
}

/**
 * A full repetition cycle of the Gregorian calendar: 146097 days, which is
 * exactly 20871 weeks. If a schedule has no match within one cycle, it never
 * has one, so the iterator can stop instead of searching forever.
 */
const CALENDAR_CYCLE_YEARS = 400;

const MONTH_CACHE_LIMIT = 4096;
const monthCache = new Map<number, MonthInfo>();

/**
 * Get cached facts about a month.
 *
 * Day matching runs per day, so the two facts that need a `Temporal`
 * construction (length of the month and the weekday of its first day) are
 * derived once per month and every other weekday is plain arithmetic.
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
 * Get the weekday of a date without constructing a `Temporal` object per call.
 *
 * @param {number} year Year of the date
 * @param {number} month Month of the date
 * @param {number} day Day of the date
 * @returns {number} Numeric weekday representation, 1 = Monday
 */
function fastDayOfWeek(year: number, month: number, day: number): number {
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
 * Aliases live in module-level tables, so the pattern is built once per table
 * instead of on every token.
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
 * `cronstrue` is the single most expensive step of `process()` (~7µs), and the
 * same normalized expression is re-described on every keystroke and by every
 * component that renders it.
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

interface Position {
  day: number;
  hour: number;
  minute: number;
  month: number;
  year: number;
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
 * Create the ticker used by `iterate`.
 *
 * Every field is laid out as a sorted list of allowed values up front (days are
 * laid out per month, since the calendar changes their domain), and the ticker
 * carries a position instead of searching. `seek` snaps a position forward to
 * the next matching instant: each field is advanced to the first allowed value
 * at or after the requested one, and an exhausted field carries into the field
 * above it.
 *
 * @param {Partial<Record<FieldName, number[]>>} ranges Allowed values per field
 * @param {CompiledDayField} dom Compiled date of month matchers
 * @param {CompiledDayField} dow Compiled weekday matchers
 * @param {boolean} isDomWild Whether the date of month is a wildcard
 * @param {boolean} isDowWild Whether the weekday is a wildcard
 * @returns {{ seek: (from: Position) => Temporal.PlainDateTime | null }} Ticker
 */
function createTicker(
  ranges: Partial<Record<FieldName, number[]>>,
  dom: CompiledDayField,
  dow: CompiledDayField,
  isDomWild: boolean,
  isDowWild: boolean,
): { seek: (from: Position) => Temporal.PlainDateTime | null } {
  const months = ranges.month;
  const hours = ranges.hour;
  const minutes = ranges.minute;
  const years = ranges.year;

  // A ticker without a month, hour or minute domain can never match; the
  // dialect tokenizer simply did not produce those fields.
  if (!months || !hours || !minutes) {
    return { seek: () => null };
  }

  const everyDay = isDomWild && isDowWild;

  let plan: number[] = [];
  let planKey = Number.NaN;

  /**
   * Lay out the matching days of a month.
   *
   * @param {number} year Year to plan
   * @param {number} month Month to plan
   * @returns {number[] | null} Sorted matching days, or `null` when every day matches
   */
  function daysOfMonth(year: number, month: number): number[] | null {
    if (everyDay) {
      return null;
    }

    const key = year * 12 + month;

    if (key === planKey) {
      return plan;
    }

    const days: number[] = [];
    const last = daysInMonth(year, month);

    for (let day = 1; day <= last; day++) {
      const domMatch = matchesAny(dom.matchers, year, month, day);
      const dowMatch = matchesAny(dow.matchers, year, month, day);

      if (isDomWild || isDowWild ? domMatch && dowMatch : domMatch || dowMatch) {
        days.push(day);
      }
    }

    plan = days;
    planKey = key;

    return days;
  }

  return {
    seek(from: Position): Temporal.PlainDateTime | null {
      let { day, hour, minute, month, year } = from;

      while (true) {
        // Without a year field the calendar repeats every 400 years, so a
        // schedule that cannot match within one cycle (e.g. `30 2`, February
        // 30th) never will: stop instead of scanning to the year limit.
        if (!years && year - from.year > CALENDAR_CYCLE_YEARS) {
          return null;
        }

        // Year: snap up to the next allowed year. Years do not repeat, so an
        // exhausted list means there is no next match at all.
        if (years) {
          const idx = lowerBound(years, year);

          if (idx === -1) {
            return null;
          }

          if (years[idx] !== year) {
            year = years[idx];
            month = 1;
            day = 1;
            hour = 0;
            minute = 0;

            continue;
          }
        }

        // Month: carry into the year once December is exhausted.
        if (month > 12) {
          year += 1;
          month = 1;
          day = 1;
          hour = 0;
          minute = 0;

          continue;
        }

        const monthIdx = lowerBound(months, month);

        if (monthIdx === -1) {
          year += 1;
          month = 1;
          day = 1;
          hour = 0;
          minute = 0;

          continue;
        }

        if (months[monthIdx] !== month) {
          month = months[monthIdx];
          day = 1;
          hour = 0;
          minute = 0;
        }

        // Day: the domain is the laid out plan of the current month.
        if (everyDay) {
          if (day > daysInMonth(year, month)) {
            month += 1;
            day = 1;
            hour = 0;
            minute = 0;

            continue;
          }
        } else {
          const days = daysOfMonth(year, month);

          if (!days || days.length === 0) {
            month += 1;
            day = 1;
            hour = 0;
            minute = 0;

            continue;
          }

          const dayIdx = lowerBound(days, day);

          if (dayIdx === -1) {
            month += 1;
            day = 1;
            hour = 0;
            minute = 0;

            continue;
          }

          if (days[dayIdx] !== day) {
            day = days[dayIdx];
            hour = 0;
            minute = 0;
          }
        }

        // Hour: carry into the next day once the day is exhausted.
        const hourIdx = lowerBound(hours, hour);

        if (hourIdx === -1) {
          day += 1;
          hour = 0;
          minute = 0;

          continue;
        }

        if (hours[hourIdx] !== hour) {
          hour = hours[hourIdx];
          minute = 0;
        }

        // Minute: carry into the next hour once the hour is exhausted.
        const minuteIdx = lowerBound(minutes, minute);

        if (minuteIdx === -1) {
          hour += 1;
          minute = 0;

          continue;
        }

        return new Temporal.PlainDateTime(year, month, day, hour, minutes[minuteIdx], 0);
      }
    },
  };
}

/**
 * Derive the validation rule of a field from its dialect definition.
 *
 * @param {Field} field Dialect definition of the field
 * @returns {FieldRule} Rule used to validate that field
 */ function toFieldRule(field: Field): FieldRule {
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
  // Derived once: the field table is the single source of truth for bounds and
  // for which node kinds each field accepts.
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
     * Compile Date of Month expression to create date matching utilities.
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
      return fastDayOfWeek(year, month, day);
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

      const ticker = createTicker(ranges, domCompiled, dowCompiled, isDomWild, isDowWild);

      // The generator yields instants strictly after `start`.
      let cursor: Position = {
        day: base.day,
        hour: base.hour,
        minute: hasSeconds ? base.minute : base.minute + 1,
        month: base.month,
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
      const offset = (fastDayOfWeek(year, month, days) - dow + 7) % 7;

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
