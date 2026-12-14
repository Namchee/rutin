import { toString as describeSchedule } from 'cronstrue';
import { Temporal } from 'temporal-polyfill/full';
import type { FieldName, NormalizedSchedule, ScheduleFormat, TokenMap } from '@/types/schedule';
import { OneBasedDayToNumber, UnixLikeMacros } from './base';
import { QuartzParser } from './quartz';
import { createTicker, daysInMonth, type Position, weekdayOf } from './ticker';

import type { ScheduleParser, ValidationResult } from './types';

interface DateToken {
  year: number[];
  month: number[];
  day: number[];
  lastDayOffset?: number;
}

interface TimeToken {
  hour: number[];
  minute: number[];
  second: number[];
}

interface CalendarInstance {
  weekday?: number[];
  year: number[];
  month: number[];
  day: number[];
  lastDayOffset?: number;
  hour: number[];
  minute: number[];
  second: number[];
}

export const DayToNumber: Record<string, number> = {
  ...OneBasedDayToNumber,
  friday: 6,
  monday: 2,
  saturday: 7,
  sunday: 1,
  thursday: 5,
  tues: 3,
  tuesday: 3,
  wednesday: 4,
};

const Macros: Record<string, string> = {
  daily: '*-*-* 00:00:00',
  hourly: '*-*-* *:00:00',
  minutely: '*-*-* *:*:00',
  monthly: '*-*-01 00:00:00',
  quarterly: '*-01,04,07,10-01 00:00:00',
  semianually: '*-01,07-01 00:00:00',
  weekly: 'Mon *-*-* 00:00:00',
  yearly: '*-01-01 00:00:00',
};

/**
 * Expand a single component into a sorted array of values within [min, max].
 * Supports wildcards, comma lists, ".." ranges, and "/" repetition.
 *
 * Will throw an error if the step repetition is not valid.
 *
 * @param {string} expr Expression to expand
 * @param {number} min Numeric lower bound of the expression
 * @param {number} max Numeric upper bound of the expression
 *
 * @returns {number[]} Numeric range of the said expression
 */
function getNumericRange(expr: string, min: number, max: number): number[] {
  const out = new Set<number>();

  for (const part of expr.split(',')) {
    if (part === '*') {
      for (let i = min; i <= max; i++) {
        out.add(i);
      }

      continue;
    }

    const rangeMatch = /^(\d+)\.\.(\d+)(?:\/(\d+))?$/.exec(part);
    if (rangeMatch) {
      const [, loStr, hiStr, stepStr] = rangeMatch;
      const lo = Number(loStr);
      const hi = Number(hiStr);
      const step = stepStr ? Number(stepStr) : 1;

      if (step <= 0) {
        throw new Error('Repetition value must be positive');
      }

      for (let i = lo; i <= hi; i += step) {
        out.add(i);
      }

      continue;
    }

    const stepMatch = /^\*?\/(\d+)$/.exec(part);
    if (stepMatch) {
      const step = Number(stepMatch[1]);

      if (step <= 0) {
        throw new Error('Repetition value must be positive');
      }

      for (let i = min; i <= max; i += step) {
        out.add(i);
      }

      continue;
    }

    // N/step
    const valueStepMatch = /^(\d+)\/(\d+)$/.exec(part);
    if (valueStepMatch) {
      const start = Number(valueStepMatch[1]);
      const step = Number(valueStepMatch[2]);

      if (step <= 0) {
        throw new Error('Repetition value must be positive');
      }

      for (let i = start; i <= max; i += step) {
        out.add(i);
      }

      continue;
    }

    const num = Number(part);
    if (!Number.isNaN(num)) {
      out.add(num);
      continue;
    }

    throw new Error(`Invalid calendar component: ${expr}`);
  }

  const values = Array.from(out).filter(v => v >= min && v <= max);
  if (values.length === 0) {
    throw new Error(`Component out of range: ${expr}`);
  }

  return values.sort((a, b) => a - b);
}

/**
 * Parse a `YYYY-MM-DD` date string into per-component value arrays.
 * Supports `*`, lists, `..` ranges, `/` repetition, and `~N` last-day-of-month.
 *
 * @param {string} expr Date expression to parse
 * @returns {DateToken} Parsed date expression, with each subtoken separated as keys
 */
function parseDate(expr: string): DateToken {
  // Split on `-`, then split the tail on `~` if present.
  const [yearPart, ...rest] = expr.split('-');

  if (!yearPart || rest.length === 0 || rest.length > 2) {
    throw new Error(`Invalid date: ${expr}`);
  }

  let monthPart: string;
  let dayPart: string;

  if (rest.length === 2) {
    [monthPart, dayPart] = rest;
  } else {
    const tildeIdx = rest[0].indexOf('~');
    if (tildeIdx === -1) {
      throw new Error(`Invalid date: ${expr}`);
    }

    monthPart = rest[0].slice(0, tildeIdx);
    dayPart = rest[0].slice(tildeIdx);
  }

  const tilde = /^~(\d*)$/.exec(dayPart);
  if (tilde) {
    const offset = tilde[1] === '' ? 1 : Number(tilde[1]);
    if (offset < 1) {
      throw new Error(`Invalid last-day offset: ${dayPart}`);
    }

    return {
      day: [],
      lastDayOffset: offset,
      month: getNumericRange(monthPart, 1, 12),
      year: getNumericRange(yearPart, 1970, 2099),
    };
  }

  return {
    day: getNumericRange(dayPart, 1, 31),
    month: getNumericRange(monthPart, 1, 12),
    year: getNumericRange(yearPart, 1970, 2099),
  };
}

/**
 * Parse a `HH:MM(:SS)?` time string into hour/minute/second arrays.
 *
 * @param {string} expr Time expression to parse
 * @returns {TimeToken} Parsed date expression, with each subtoken separated as keys
 */
function parseTime(expr: string): TimeToken {
  const parts = expr.split(':');
  if (parts.length < 2 || parts.length > 3) {
    throw new Error(`Invalid time: ${expr}`);
  }

  return {
    hour: getNumericRange(parts[0], 0, 23),
    minute: getNumericRange(parts[1], 0, 59),
    second: getNumericRange(parts[2] ?? '0', 0, 59),
  };
}

/**
 * Parse a weekday component (names, comma lists, `..` ranges) into day numbers 1-7.
 *
 * Will throw an error if the range is invalid.
 *
 * @param  {string} expr Expression to parse
 * @returns {number[] | undefined} Numeric range of the weekday. Or `undefined` if it
 * doesn't exist.
 */
function parseWeekday(expr: string): number[] | undefined {
  const out = new Set<number>();

  for (const part of expr.split(',')) {
    const range = /^([a-z]+)\.\.([a-z]+)$/i.exec(part);
    if (range) {
      const lo = DayToNumber[range[1].toLowerCase()];
      const hi = DayToNumber[range[2].toLowerCase()];
      if (lo === undefined || hi === undefined) {
        throw new Error(`Invalid weekday range: ${part}`);
      }

      for (let d = lo; d <= hi; d++) {
        out.add(d);
      }

      continue;
    }

    const num = DayToNumber[part.toLowerCase()];
    if (num === undefined) {
      throw new Error(`Invalid weekday: ${part}`);
    }

    out.add(num);
  }

  return out.size > 0 ? Array.from(out) : undefined;
}

/**
 * Copy a value list and sort it ascending.
 *
 * The ticker advances each field with a binary search, so every domain it is
 * given has to be ordered. Systemd's own range expansion keeps insertion order
 * (`3,2` stays `3,2`), hence the copy-and-sort.
 *
 * @param {number[]} values Values to order
 * @returns {number[]} Ascending copy
 */
function ascending(values: number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/**
 * Weekday of the given date in systemd's convention (Sun=1..Sat=7), matching
 * `OneBasedDayToNumber`. `Temporal.PlainDate.dayOfWeek` is Mon=1..Sun=7, so
 * shift it by one.
 */
function dayOfWeek(year: number, month: number, day: number): number {
  return (weekdayOf(year, month, day) % 7) + 1;
}

/**
 * Lay out the matching days of a month for this spec.
 *
 * Weekday and day-of-month must both match, and `~N` counts back from the end
 * of the month instead of picking from the day list.
 *
 * @param {CalendarInstance} spec Calendar instance
 * @param {number} year Year to plan
 * @param {number} month Month to plan
 * @returns {number[]} Ascending matching days, possibly empty
 */
function matchingDays(spec: CalendarInstance, year: number, month: number): number[] {
  const last = daysInMonth(year, month);
  const weekdays = spec.weekday === undefined ? undefined : new Set(spec.weekday);

  if (spec.lastDayOffset !== undefined) {
    const day = last - spec.lastDayOffset + 1;

    if (day < 1 || day > last) {
      return [];
    }

    return weekdays === undefined || weekdays.has(dayOfWeek(year, month, day)) ? [day] : [];
  }

  const days: number[] = [];

  for (const day of spec.day) {
    if (day < 1 || day > last) {
      continue;
    }

    if (weekdays !== undefined && !weekdays.has(dayOfWeek(year, month, day))) {
      continue;
    }

    days.push(day);
  }

  return days.sort((a, b) => a - b);
}

/**
 * Best-effort attribution of an unrecognised token to a calendar component,
 * so the UI can highlight the offending field.
 */
function guessField(part: string): FieldName {
  if (part.includes(':')) {
    return 'time';
  }

  if (part.includes('-') || part.includes('~')) {
    return 'date';
  }

  if (/^[a-z]/i.test(part)) {
    return 'dayOfWeek';
  }

  return 'date';
}

const FieldOrder: FieldName[] = ['dayOfWeek', 'date', 'time'];

/**
 * Parse raw string expression into Systemd OnCalendar tokens.
 *
 * Will throw an Error if the expression is unparseable due to unknown
 * or missing fields.
 *
 * @param {string} expr Expression to parse
 * @returns {TokenMap} Key-value store of token with their positions.
 */
/**
 * Whether a token looks like a `HH:MM(:SS)` time component.
 */
function isTimeToken(token: string): boolean {
  return token.includes(':');
}

/**
 * Whether a token looks like a `YYYY-MM-DD` or `YYYY-MM~N` date component.
 */
function isDateToken(token: string): boolean {
  return /^\S+-\S+-\S+$/.test(token) || token.includes('~');
}

/**
 * Whether a token looks like a weekday name, list or `..` range.
 */
function isWeekdayToken(token: string): boolean {
  return (
    DayToNumber[token.toLowerCase()] !== undefined ||
    /^[a-z]+(?:\.\.[a-z]+)?(?:,[a-z]+)*$/i.test(token)
  );
}

/**
 * Attribute a token to a calendar component.
 *
 * @param {string} token Raw component
 * @returns {FieldName | undefined} The component it belongs to, if recognised
 */
function classifyPart(token: string): FieldName | undefined {
  if (isWeekdayToken(token)) {
    return 'dayOfWeek';
  }

  if (isTimeToken(token)) {
    return 'time';
  }

  if (isDateToken(token)) {
    return 'date';
  }

  return undefined;
}

/**
 * Character range of a raw component inside the expression.
 *
 * @param {string[]} raw Components of the expression
 * @param {number} index Index of the component
 * @returns {[number, number]} Start and end offset, end exclusive
 */
function positionOf(raw: string[], index: number): [number, number] {
  let start = 0;

  for (let i = 0; i < index; i++) {
    start += raw[i].length + 1;
  }

  return [start, start + raw[index].length];
}

function tokenize(expr: string): TokenMap {
  const raw: string[] = Array.from(expr.matchAll(/\S+/g), match => match[0]);
  const tokens: TokenMap = {};

  let lastOrderIndex = -1;

  for (let i = 0; i < raw.length; i++) {
    const part = raw[i];
    const kind = classifyPart(part);
    if (kind === undefined) {
      throw new CalendarError(`Unrecognised calendar component: ${part}`, guessField(part));
    }

    const orderIndex = FieldOrder.indexOf(kind);
    if (orderIndex < lastOrderIndex) {
      throw new CalendarError(`Out-of-order calendar component: ${part}`, guessField(part));
    }

    tokens[kind] = {
      position: positionOf(raw, i),
      value: part,
    };

    lastOrderIndex = orderIndex + 1;
  }

  return tokens;
}

/**
 * Parse token maps into SystemD OnCalendar instance.
 *
 * @param {TokenMap} tokens Tokenized expressions
 * @returns {CalendarInstance} SystemD OnCalendar instance.
 */
function parseSpec(tokens: TokenMap): CalendarInstance {
  const weekday = tokens.dayOfWeek?.value;
  const date = tokens.date?.value ?? '*-*-*';
  const time = tokens.time?.value ?? '00:00:00';

  const d = parseDate(date);
  const t = parseTime(time);

  return {
    day: d.day,
    hour: t.hour,
    lastDayOffset: d.lastDayOffset,
    minute: t.minute,
    month: d.month,
    second: t.second,
    weekday: weekday ? parseWeekday(weekday) : undefined,
    year: d.year,
  };
}

class CalendarError extends Error {
  constructor(
    message: string,
    public readonly field: FieldName,
  ) {
    super(message);
  }
}

export function* generator(expr: string, start: Temporal.PlainDateTime) {
  const tokens = tokenize(expr);
  if (Object.keys(tokens).length === 0) {
    return undefined;
  }

  const spec = parseSpec(tokens);

  const ticker = createTicker({
    days: (year, month) => matchingDays(spec, year, month),
    hours: ascending(spec.hour),
    minutes: ascending(spec.minute),
    months: ascending(spec.month),
    seconds: ascending(spec.second),
    years: ascending(spec.year),
  });

  let cursor: Position = {
    day: start.day,
    hour: start.hour,
    minute: start.minute,
    month: start.month,
    second: start.second + 1,
    year: start.year,
  };

  while (true) {
    const next = ticker.seek(cursor);

    if (next === null) {
      return;
    }

    yield next;

    cursor = {
      day: next.day,
      hour: next.hour,
      minute: next.minute,
      month: next.month,
      second: next.second + 1,
      year: next.year,
    };
  }
}

const WeekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Split a `YYYY-MM-DD` or `YYYY-MM~N` date expression into raw components.
 */
function splitSystemdDate(expr: string): { year: string; month: string; day: string } {
  const [year, ...rest] = expr.split('-');

  let monthPart: string;
  let dayPart: string;

  if (rest.length === 2) {
    [monthPart, dayPart] = rest;
  } else {
    const tildeIdx = rest[0].indexOf('~');
    monthPart = rest[0].slice(0, tildeIdx);
    dayPart = rest[0].slice(tildeIdx);
  }

  return { day: dayPart, month: monthPart, year };
}

/**
 * Convert a systemd component expression (`a..b` ranges, `N/step`, leading
 * zeroes) into cron syntax (`a-b` ranges).
 */
function systemdComponentToCron(token: string): string {
  if (token === '*') {
    return '*';
  }

  return token
    .split(',')
    .map(part => {
      const range = /^(\d+)\.\.(\d+)(?:\/(\d+))?$/.exec(part);
      if (range) {
        const step = range[3] ? `/${range[3]}` : '';
        return `${Number(range[1])}-${Number(range[2])}${step}`;
      }

      const stepMatch = /^(\d+)\/(\d+)$/.exec(part);
      if (stepMatch) {
        return `${Number(stepMatch[1])}/${stepMatch[2]}`;
      }

      if (/^\d+$/.test(part)) {
        return String(Number(part));
      }

      return part;
    })
    .join(',');
}

/**
 * Convert a systemd day-of-month component to cron syntax, mapping the `~N`
 * last-day marker to `L` / `L-(N-1)`.
 */
function systemdDayToCron(token: string): string {
  const tilde = /^~(\d*)$/.exec(token);
  if (tilde) {
    const offset = tilde[1] === '' ? 1 : Number(tilde[1]);
    return offset === 1 ? 'L' : `L-${offset - 1}`;
  }

  return systemdComponentToCron(token);
}

/**
 * Convert a systemd weekday expression (`Mon`, `Mon..Fri`, `Sat,Sun`) into a
 * numeric one-based day-of-week expression (Sun=1..Sat=7).
 */
function systemdWeekdayToOneBased(token: string): string {
  if (token === '*') {
    return '*';
  }

  return token
    .split(',')
    .map(part => {
      const range = /^([a-z]+)\.\.([a-z]+)$/i.exec(part);
      if (range) {
        const lo = DayToNumber[range[1].toLowerCase()];
        const hi = DayToNumber[range[2].toLowerCase()];
        if (lo !== undefined && hi !== undefined) {
          return `${lo}-${hi}`;
        }

        return part;
      }

      const num = DayToNumber[part.toLowerCase()];
      if (num === undefined) {
        return part;
      }

      return String(num);
    })
    .join(',');
}

/**
 * Decompose a systemd token map (keyed `dayOfWeek`/`date`/`time`) into cron
 * per-field values.
 */
export function decomposeSystemdTokens(tokens: TokenMap): Partial<Record<FieldName, string>> {
  const fields: Partial<Record<FieldName, string>> = {};

  if (tokens.dayOfWeek !== undefined) {
    fields.dayOfWeek = systemdWeekdayToOneBased(tokens.dayOfWeek.value);
  }

  if (tokens.date !== undefined) {
    const { year, month, day } = splitSystemdDate(tokens.date.value);
    fields.year = systemdComponentToCron(year);
    fields.month = systemdComponentToCron(month);
    fields.dayOfMonth = systemdDayToCron(day);
  } else {
    fields.year = '*';
    fields.month = '*';
    fields.dayOfMonth = '*';
  }

  if (tokens.time !== undefined) {
    const [hourPart, minutePart, secondPart] = tokens.time.value.split(':');
    fields.hour = systemdComponentToCron(hourPart);
    fields.minute = systemdComponentToCron(minutePart);
    fields.second = secondPart !== undefined ? systemdComponentToCron(secondPart) : '0';
  } else {
    fields.hour = '0';
    fields.minute = '0';
    fields.second = '0';
  }

  return fields;
}

/**
 * Tokenize a 5-field cron expression (minute hour day-of-month month
 * day-of-week), computing positions over the given string.
 */
function tokenizeCron(expr: string): TokenMap {
  const tokens = Array.from(expr.trim().matchAll(/\S+/g), match => ({
    position: [match.index, match.index + match[0].length] as [number, number],
    value: match[0],
  }));

  return {
    dayOfMonth: tokens[2],
    dayOfWeek: tokens[4],
    hour: tokens[1],
    minute: tokens[0],
    month: tokens[3],
  };
}

/**
 * Shift a day-of-week value to a zero-based index, treating both `0` and `7`
 * as Sunday.
 *
 * @param {number} value Day-of-week value in the source convention
 * @param {boolean} zeroBased Whether the source counts Sunday as 0
 * @returns {number} Day index, Sunday = 0
 */
function toDayIndex(value: number, zeroBased: boolean): number {
  if (zeroBased) {
    return value === 7 ? 0 : value;
  }

  return value === 0 ? 0 : value - 1;
}

/**
 * Expand a cron day-of-week token to sorted zero-based day indexes
 * using the source format's convention.
 *
 * @returns sorted indexes, or `null` when the token cannot be expanded
 */
function expandDowIndexes(token: string, from: ScheduleFormat): number[] | null {
  const zeroBased = from === 'unix' || from === 'node';
  let expr = token.replace(/(\d+)-(\d+)/g, '$1..$2');

  if (!zeroBased) {
    // Quartz allows 0 as an alternate spelling of Sunday.
    expr = expr.replace(/(^|,)0(?=$|,)/g, '$11');
  }

  try {
    const values = getNumericRange(expr, zeroBased ? 0 : 1, 7);
    const indexes = new Set<number>();

    for (const value of values) {
      indexes.add(toDayIndex(value, zeroBased));
    }

    return Array.from(indexes).sort((a, b) => a - b);
  } catch {
    return null;
  }
}

/**
 * Convert a cron day-of-week token to a systemd weekday expression.
 */
function toWeekday(token: string | undefined, from: ScheduleFormat): string | undefined {
  if (token === undefined || token === '*' || token === '?') {
    return undefined;
  }

  if (/[LW#]/.test(token)) {
    return token;
  }

  const indexes = expandDowIndexes(token, from);
  if (indexes === null) {
    return token;
  }

  if (indexes.length === 7) {
    return undefined;
  }

  const parts: string[] = [];
  for (let i = 0; i < indexes.length; ) {
    let j = i;
    while (j + 1 < indexes.length && indexes[j + 1] === indexes[j] + 1) {
      j++;
    }

    if (j > i) {
      parts.push(`${WeekdayNames[indexes[i]]}..${WeekdayNames[indexes[j]]}`);
    } else {
      parts.push(WeekdayNames[indexes[i]]);
    }

    i = j + 1;
  }

  return parts.join(',');
}

/**
 * Convert a cron component expression (`a-b` ranges) into systemd syntax
 * (`a..b`).
 */
function cronComponentToSystemd(token: string): string {
  return token
    .split(',')
    .map(part => {
      const range = /^(\d+)-(\d+)(?:\/(\d+))?$/.exec(part);
      if (range) {
        const step = range[3] ? `/${range[3]}` : '';
        return `${range[1]}..${range[2]}${step}`;
      }

      // Zero-pad single digits to match systemd conventions (`09`, `05`).
      if (/^\d$/.test(part)) {
        return `0${part}`;
      }

      return part;
    })
    .join(',');
}

/**
 * Convert a cron day-of-month token to systemd syntax, mapping `L` (last day
 * of month) to `~1` and `L-N` to `~N+1`.
 */
function dayToSystemd(token: string): string {
  if (token === '?') {
    return '*';
  }

  if (token === 'L') {
    return '~1';
  }

  const lx = /^L-(\d+)$/.exec(token);
  if (lx) {
    return `~${Number(lx[1]) + 1}`;
  }

  return cronComponentToSystemd(token);
}

// probably the worst design I've written here.
// Maybe need a revisit?
export const SystemdParser: ScheduleParser = {
  convert(tokens: TokenMap, raw: string, from: ScheduleFormat) {
    if (from === 'systemd') {
      return {
        tokens,
        value: raw,
      };
    }

    // Expand Unix/Node @-macros to cron syntax and convert as a Unix source.
    let sourceTokens = tokens;
    let sourceFrom = from;
    if ((from === 'unix' || from === 'node') && raw.trim() in UnixLikeMacros) {
      const actual = UnixLikeMacros[raw.trim()];
      sourceTokens = tokenizeCron(actual);
      sourceFrom = 'unix';
    }

    const minute = sourceTokens.minute?.value;
    const hour = sourceTokens.hour?.value;
    const second = sourceTokens.second?.value;
    const dayOfMonth = sourceTokens.dayOfMonth?.value;
    const month = sourceTokens.month?.value;
    const year = sourceTokens.year?.value;
    const dayOfWeek = sourceTokens.dayOfWeek?.value;

    const weekday = toWeekday(dayOfWeek, sourceFrom);
    const date = [
      year === undefined ? '*' : cronComponentToSystemd(year),
      month === undefined ? '*' : cronComponentToSystemd(month),
      dayOfMonth === undefined ? '*' : dayToSystemd(dayOfMonth),
    ].join('-');
    const time = [
      hour === undefined ? '*' : cronComponentToSystemd(hour),
      minute === undefined ? '*' : cronComponentToSystemd(minute),
      second === undefined ? '00' : cronComponentToSystemd(second),
    ].join(':');

    const parts: string[] = [];
    if (weekday !== undefined) {
      parts.push(weekday);
    }
    if (date !== '*-*-*') {
      parts.push(date);
    }
    parts.push(time);

    const value = parts.join(' ');

    let outputTokens: TokenMap;
    try {
      outputTokens = tokenize(value);
    } catch {
      outputTokens = {};
    }

    return {
      tokens: outputTokens,
      value,
    };
  },

  normalize(expr: string): NormalizedSchedule {
    let trimmed = expr.trim();

    if (trimmed in Macros) {
      trimmed = Macros[trimmed];
    }

    let tokens: TokenMap;
    try {
      tokens = tokenize(trimmed);
    } catch {
      return {
        tokens: {},
        value: trimmed,
      };
    }

    const parts: string[] = [];
    if (tokens.dayOfWeek) {
      parts.push(tokens.dayOfWeek.value);
    }
    if (tokens.date) {
      parts.push(tokens.date.value);
    }
    if (tokens.time) {
      parts.push(tokens.time.value);
    }

    const value = parts.join(' ').trim();

    return {
      tokens,
      value,
    };
  },

  process(expr: string): ValidationResult {
    const trimmedExpr = expr.trim();

    let mightBeMacro = false;
    for (const macro of Object.keys(Macros)) {
      if (macro.startsWith(expr)) {
        mightBeMacro = true;
        break;
      }
    }

    if (mightBeMacro) {
      // it's complete
      if (trimmedExpr in Macros) {
        return {
          descriptor: describeSchedule(
            QuartzParser.convert(tokenize(Macros[trimmedExpr]), Macros[trimmedExpr], 'systemd')
              .value,
          ),
          generator: generator(Macros[trimmedExpr], Temporal.Now.plainDateTimeISO()),
          normal: false,
          status: 'valid',
          tokens: tokenize(Macros[trimmedExpr]),
        };
      }

      return {
        error: [],
        normal: true, // do not attempt to normalize
        status: 'incomplete',
        tokens: {},
      };
    }

    let tokens: TokenMap;
    try {
      tokens = tokenize(trimmedExpr);
    } catch (err) {
      return {
        error: [err instanceof CalendarError ? err.field : 'date'],
        normal: false,
        status: 'invalid',
        tokens: {},
      };
    }

    if (Object.keys(tokens).length === 0) {
      return {
        error: [],
        normal: false,
        status: 'incomplete',
        tokens: {},
      };
    }

    const errors: FieldName[] = [];
    if (tokens.dayOfWeek) {
      try {
        parseWeekday(tokens.dayOfWeek.value);
      } catch {
        errors.push('dayOfWeek');
      }
    }

    if (tokens.date) {
      try {
        parseDate(tokens.date.value);
      } catch {
        errors.push('date');
      }
    }

    if (tokens.time) {
      try {
        parseTime(tokens.time.value);
      } catch {
        errors.push('time');
      }
    }

    if (errors.length > 0) {
      return {
        error: errors,
        normal: false,
        status: 'invalid',
        tokens,
      };
    }

    try {
      return {
        descriptor: describeSchedule(
          QuartzParser.convert(
            tokenize(SystemdParser.normalize(trimmedExpr).value),
            SystemdParser.normalize(trimmedExpr).value,
            'systemd',
          ).value,
        ),
        generator: generator(trimmedExpr, Temporal.Now.plainDateTimeISO()),
        normal: SystemdParser.normalize(trimmedExpr).value === trimmedExpr,
        status: 'valid',
        tokens,
      };
    } catch {
      return {
        error: [],
        normal: false,
        status: 'invalid',
        tokens,
      };
    }
  },
};
