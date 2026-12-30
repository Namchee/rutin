import { Temporal } from 'temporal-polyfill/full';
import type { Expression, FieldNode } from '@/types/lexer';
import type { FieldName, NormalizedSchedule, ScheduleFormat, TokenMap } from '@/types/schedule';
import { describeSegments } from '../descriptor';
import {
  expandValues,
  isMultiExpression,
  type NumericBounds,
  parseExpression,
} from '../expression';
import { createTicker, daysInMonth, type Position, weekdayOf } from './ticker';
import type { ScheduleParser } from './types';
import {
  BASIC_NODES,
  type FieldRule,
  type LastDayKind,
  validateExpression,
  type WildcardKind,
} from './validator';

interface ParsedNormalizedSchedule extends NormalizedSchedule {
  expressions: Partial<Record<FieldName, Expression>>;
}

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

const PART_PATTERN = /^(\d+)(?:-(\d+))?(?:\/(\d+))?$/;

interface Convention {
  expandWrappedRange: boolean;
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
      // means the same days.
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

const RANGE_CACHE_LIMIT = 1024;
const rangeCache = new Map<string, number[]>();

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
export function getNumericRange(token: string, min: number, max: number): number[] {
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
}

/**
 * Replace field aliases in a token map while preserving token positions.
 *
 * @param {TokenMap} tokens Tokens to process
 * @param {Partial<Record<FieldName, Field>>} fields Dialect definition of every field
 * @returns {TokenMap} Tokens with aliases expanded
 */
export function applyAliases(
  tokens: TokenMap,
  fields: Partial<Record<FieldName, Field>>,
): TokenMap {
  const out: TokenMap = {};
  for (const [name, v] of Object.entries(tokens)) {
    if (!v || typeof v.value !== 'string') {
      continue;
    }

    const def = fields[name as FieldName];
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
}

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
export function collapseExpressions(token: string, field: Field): string {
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
    values = getNumericRange(t, min, max);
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
  for (let i = 0; i < values.length;) {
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
}

/**
 * Map a day-of-week value from the parser's own convention onto `Temporal`'s
 * convention.
 *
 * @param {number} value Day-of-week value in the parser's convention
 * @param {boolean} isDoWZeroBased Whether the parser counts Sunday as 0
 * @returns {number} Equivalent value in Temporal's convention
 */
function toTemporalDow(value: number, isDoWZeroBased: boolean): number {
  const zeroBased = isDoWZeroBased ? value : value === 1 || value === 0 ? 0 : value - 1;

  return zeroBased === 0 ? 7 : zeroBased;
}

/**
 * Build the matcher of a plain numeric day field.
 *
 * `dayOfMonth` values are compared against the day itself, `dayOfWeek` values
 * are shifted to `Temporal`'s convention first and compared against the
 * weekday of the candidate date.
 *
 * @param {'dom' | 'dow'} field Which day field this matcher belongs to
 * @param {number[]} values Allowed values, already in the field's convention
 * @param {boolean} isDoWZeroBased Whether day of week is zero-based
 * @returns {DayMatcher} Matcher accepting the dates the field allows
 */
function numericDayMatcher(
  field: 'dom' | 'dow',
  values: number[],
  isDoWZeroBased: boolean,
): DayMatcher {
  // 0 and 7 are both Sunday.
  const allowed = new Set(
    field === 'dow' ? values.map(value => toTemporalDow(value, isDoWZeroBased)) : values,
  );

  return (year, month, day) => allowed.has(field === 'dom' ? day : weekdayOf(year, month, day));
}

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

/**
 * Find the specified last day of week of the current month (e.g: last friday of the month).
 *
 * @param {number} year Current year
 * @param {number} month Current month
 * @param {number} dow Weekday numeric representation, 1 = Monday
 * @returns {number} Numeric representation of specified last day of week of the current month
 */
function lastDayOfWeekInMonth(year: number, month: number, dow: number): number {
  const days = daysInMonth(year, month);
  const offset = (weekdayOf(year, month, days) - dow + 7) % 7;

  return days - offset;
}

/**
 * Get the last weekday of the month.
 *
 * @param {number} year Current year
 * @param {number} month Current month
 * @returns {number} Numeric representation of last weekday of the month
 */
function lastWeekdayOfMonth(year: number, month: number): number {
  const last = daysInMonth(year, month);
  const dow = weekdayOf(year, month, last);

  if (dow === 6) {
    return last - 1;
  }

  if (dow === 7) {
    return last - 2;
  }

  return last;
}

/**
 * Get the nearest weekday from a day.
 *
 * @param {number} year Current year
 * @param {number} month Current month
 * @param {number} target Numeric representation of the day
 * @returns {number} Numeric representation of nearest weekday
 */
function nearestWeekdayToDay(year: number, month: number, target: number): number {
  const day = Math.min(target, daysInMonth(year, month));
  const dow = weekdayOf(year, month, day);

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
}

/**
 * Get nth weekday of the month.
 *
 * @param {number} year Current year
 * @param {number} month Current month
 * @param {number} dow Current weekday, 1 = Monday
 * @param {number} n xth day to get
 * @returns {number | null} A number representing the day of the month, or `null` if it does not exist
 */
function nthDayOfWeekInMonth(year: number, month: number, dow: number, n: number): number | null {
  const days = daysInMonth(year, month);
  const day = 1 + ((dow - weekdayOf(year, month, 1) + 7) % 7) + (n - 1) * 7;

  return day <= days ? day : null;
}

/**
 * Compile a date-of-month expression node into a day matcher.
 *
 * Only calendar-dependent nodes are handled here; plain numeric nodes are
 * expanded before this is called.
 *
 * @param {FieldNode} node Parsed date-of-month expression
 * @returns {DayMatcher | null} Matcher for a special node, or `null` if unsupported
 */
function compileDOMExpression(node: FieldNode): DayMatcher | null {
  switch (node.type) {
    case 'lastDay': {
      if (node.kind === 'day') {
        const lastDay = monthly(daysInMonth);

        return (y, m, d) => d === lastDay(y, m);
      }

      const lastWeekday = monthly(lastWeekdayOfMonth);

      return (y, m, d) => d === lastWeekday(y, m);
    }

    case 'nearestWeekday': {
      const target = node.value.value;
      const nearest = monthly((y, m) => nearestWeekdayToDay(y, m, target));

      return (y, m, d) => d === nearest(y, m);
    }

    case 'lastOffset': {
      const n = node.value.value;
      const target = monthly((y, m) => daysInMonth(y, m) - n);

      return (y, m, d) => {
        const day = target(y, m);

        return d === day && day >= 1;
      };
    }

    default:
      return null;
  }
}

/**
 * Compile a weekday expression node into a day matcher.
 *
 * Only calendar-dependent nodes are handled here; plain numeric nodes are
 * expanded before this is called.
 *
 * @param {FieldNode} node Parsed weekday expression
 * @param {boolean} isDoWZeroBased Whether day of week is zero-based
 * @returns {DayMatcher | null} Matcher for a special node, or `null` if unsupported
 */
function compileDOWExpression(node: FieldNode, isDoWZeroBased: boolean): DayMatcher | null {
  switch (node.type) {
    case 'lastDay': {
      if (node.kind !== 'day') {
        return null;
      }

      // Bare `L` on day-of-week means Saturday, 6 in Temporal's convention.
      return (y, m, d) => weekdayOf(y, m, d) === 6;
    }

    case 'lastDayOfWeek': {
      const dow = toTemporalDow(node.dow.value, isDoWZeroBased);
      const lastDow = monthly((y, m) => lastDayOfWeekInMonth(y, m, dow));

      return (y, m, d) => d === lastDow(y, m);
    }

    case 'nearestWeekday': {
      const target = node.value.value;
      const nearest = monthly((y, m) => nearestWeekdayToDay(y, m, target));

      return (y, m, d) => d === nearest(y, m);
    }

    case 'dayOfWeek': {
      const dow = toTemporalDow(node.dow.value, isDoWZeroBased);
      const nth = monthly((y, m) => nthDayOfWeekInMonth(y, m, dow, node.nth.value) ?? -1);

      return (y, m, d) => d === nth(y, m);
    }

    case 'lastOffset': {
      const n = node.value.value;
      let dow = 6 - n;
      while (dow <= 0) {
        dow += 7;
      }

      return (y, m, d) => weekdayOf(y, m, d) === dow;
    }

    default:
      return null;
  }
}

/**
 * Compile one day expression node into a matcher.
 *
 * @param {FieldNode} node Parsed day expression
 * @param {'dom' | 'dow'} field Field the node belongs to
 * @param {boolean} isDoWZeroBased Whether day of week is zero-based
 * @param {NumericBounds} bounds Bounds of the field
 * @returns {DayMatcher | null} Compiled matcher, or `null` if unsupported
 */
function compileDayNode(
  node: FieldNode,
  field: 'dom' | 'dow',
  isDoWZeroBased: boolean,
  bounds: NumericBounds,
): DayMatcher | null {
  const values = expandValues(node, bounds);

  if (values !== undefined) {
    return numericDayMatcher(field, values, isDoWZeroBased);
  }

  return field === 'dom' ? compileDOMExpression(node) : compileDOWExpression(node, isDoWZeroBased);
}

/**
 * Perform compilation to day of month / week for easier comparison.
 *
 * @param {FieldNode | undefined} node Parsed day expression
 * @param {'dom' | 'dow'} field Field of interest
 * @param {boolean} isDoWZeroBased Whether day of week is zero-based
 * @returns {CompiledDayField} A 'compiled' day field that will be used for later iteration
 */
function compileDayField(
  node: FieldNode | undefined,
  field: 'dom' | 'dow',
  isDoWZeroBased: boolean,
): CompiledDayField {
  if (!node) {
    throw new Error('Schedule expression is not valid!');
  }

  const bounds: NumericBounds = {
    max: field === 'dom' ? 31 : 7,
    min: field === 'dom' ? 1 : 0,
  };
  const values = expandValues(node, bounds);

  if (values !== undefined) {
    return {
      hasSpecial: false,
      matchers: [numericDayMatcher(field, values, isDoWZeroBased)],
    };
  }

  const parts: FieldNode[] = isMultiExpression(node) ? node.value : [node];
  const matchers: DayMatcher[] = [];

  for (const part of parts) {
    const matcher = compileDayNode(part, field, isDoWZeroBased, bounds);

    if (!matcher) {
      throw new Error('Schedule expression is not valid!');
    }

    matchers.push(matcher);
  }

  return { hasSpecial: true, matchers };
}

/**
 * Checks whether the provided expression is already normalized or not.
 *
 * @param {string} expr Expression to check
 * @param {(expr: string) => NormalizedSchedule} normalize Normalizer of the parser
 * @returns {boolean} `true` if the expression is already normalized
 */
export function isNormal(expr: string, normalize: (expr: string) => NormalizedSchedule): boolean {
  return normalize(expr).value === expr;
}

/**
 * Parse normalized tokens once for the descriptor.
 *
 * @param {TokenMap} tokens Normalized token field to value mapping
 * @param {boolean} isDoWZeroBased Whether day-of-week uses zero-based indexing
 * @returns {Partial<Record<FieldName, Expression>>} Parsed field expressions
 */
function parseTokenExpressions(
  tokens: TokenMap,
  isDoWZeroBased: boolean,
): Partial<Record<FieldName, Expression>> {
  const expressions: Partial<Record<FieldName, Expression>> = {};

  for (const [name, token] of Object.entries(tokens)) {
    if (!token) {
      continue;
    }

    const field = name as FieldName;
    const value =
      field === 'dayOfWeek' && isDoWZeroBased ? toOneBasedDayOfWeek(token.value) : token.value;
    const node = parseExpression(value);

    if (node) {
      expressions[field] = node;
    }
  }

  return expressions;
}

/**
 * Perform a normalization on the current expression.
 *
 * A normalization is a process that:
 *   1. Removes extratenous whitespaces
 *   2. Replaces day / month alias with numerical values
 *   3. Simplify range operations
 *
 * @param {string} expr Expression to normalize
 * @param {Record<string, string> | undefined} macros Supported macros of the parser
 * @param {(expr: string) => TokenMap} tokenizer Tokenizer of the parser
 * @param {Partial<Record<FieldName, Field>>} fields Dialect definition of every field
 * @param {FieldName[]} fieldOrder Canonical field order
 * @param {boolean} isDoWZeroBased Whether day-of-week uses zero-based indexing
 * @returns {ParsedNormalizedSchedule} Normalized expression with parsed expressions
 */
function normalizeExpression(
  expr: string,
  macros: Record<string, string> | undefined,
  tokenizer: (expr: string) => TokenMap,
  fields: Partial<Record<FieldName, Field>>,
  fieldOrder: FieldName[],
  isDoWZeroBased = false,
): ParsedNormalizedSchedule {
  if (macros && expr.trim() in macros) {
    const tokens = tokenizer(macros[expr.trim()]);

    return {
      expressions: parseTokenExpressions(tokens, isDoWZeroBased),
      tokens,
      value: macros[expr.trim()],
    };
  }

  const tokens = tokenizer(expr.trim());
  const normalizedTokens: TokenMap = {};

  const collapsed: string[] = [];
  for (const name of fieldOrder) {
    const fieldName = name as FieldName;

    if (tokens[fieldName] && fields[fieldName]) {
      const endResult = collapseExpressions(tokens[fieldName].value, fields[fieldName]);
      const startPos = tokens[fieldName].position[0];

      collapsed.push(endResult);
      normalizedTokens[fieldName] = {
        position: [startPos, startPos + endResult.length],
        value: endResult,
      };
    }
  }

  return {
    expressions: parseTokenExpressions(normalizedTokens, isDoWZeroBased),
    tokens: normalizedTokens,
    value: collapsed.filter(Boolean).join(' '),
  };
}

/**
 * Create a date time generator for the current expression.
 *
 * @param {string} expr Schedule expression
 * @param {Temporal.PlainDateTime} start Starting date time
 * @param {Partial<Record<FieldName, Field>>} fields Dialect definition of every field
 * @param {FieldName[]} fieldOrder Canonical field order
 * @param {(expr: string) => TokenMap} tokenizer Tokenizer of the parser
 * @param {boolean} isDoWZeroBased Whether day of week is zero-based
 * @returns {Generator<Temporal.PlainDateTime, unknown, unknown>} Generator object that yields
 * `Temporal.PlainDateTime` object
 */
function* iterateSchedule(
  expr: string,
  start: Temporal.PlainDateTime,
  fields: Partial<Record<FieldName, Field>>,
  fieldOrder: FieldName[],
  tokenizer: (expr: string) => TokenMap,
  isDoWZeroBased: boolean,
): Generator<Temporal.PlainDateTime, unknown, unknown> {
  const tokens = applyAliases(tokenizer(expr), fields);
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

    ranges[name] = getNumericRange(value, def.min, def.max);
  }

  const domCompiled = compileDayField(
    parseExpression(tokens.dayOfMonth?.value ?? ''),
    'dom',
    isDoWZeroBased,
  );
  const dowCompiled = compileDayField(
    parseExpression(tokens.dayOfWeek?.value ?? ''),
    'dow',
    isDoWZeroBased,
  );

  const isDomWild = ['*', '?'].includes(tokens.dayOfMonth?.value ?? '');
  const isDowWild = ['*', '?'].includes(tokens.dayOfWeek?.value ?? '');

  const hasSeconds = tokens.second !== undefined;

  if (!ranges.month || !ranges.hour || !ranges.minute) {
    return;
  }

  const ticker = createTicker({
    days: createDayPlanner(domCompiled, dowCompiled, isDomWild, isDowWild),
    hours: ranges.hour,
    minutes: ranges.minute,
    months: ranges.month,
    years: ranges.year,
  });

  let cursor: Position = {
    day: start.day,
    hour: start.hour,
    minute: hasSeconds ? start.minute : start.minute + 1,
    month: start.month,
    second: 0,
    year: start.year,
  };

  while (true) {
    const matched = ticker.seek(cursor);

    if (matched === null) {
      return;
    }

    if (hasSeconds && ranges.second) {
      const pastStart = Temporal.PlainDateTime.compare(matched, start) > 0;
      const { day, hour, minute, month, year } = matched;

      for (const sec of ranges.second) {
        if (
          !pastStart &&
          Temporal.PlainDateTime.compare(matched.with({ second: sec }), start) <= 0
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
      second: 0,
      year: matched.year,
    };
  }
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
    convert,

    /**
     * Create a date time generator for the current expression.
     *
     * @param {string} expr Schedule expression
     * @param {Temporal.PlainDateTime} start Starting date time
     * @returns {Generator<Temporal.PlainDateTime, unknown, unknown>} Generator object that yields
     * `Temporal.PlainDateTime` object
     */
    iterate(
      expr: string,
      start: Temporal.PlainDateTime,
    ): Generator<Temporal.PlainDateTime, unknown, unknown> {
      return iterateSchedule(expr, start, fields, fieldOrder, tokenizer, isDoWZeroBased);
    },

    /**
     * Perform a normalization on the current expression.
     *
     * @param {string} expr Expression to normalize
     * @returns {NormalizedSchedule} Normalized expression
     */
    normalize(expr: string): NormalizedSchedule {
      return normalizeExpression(expr, macros, tokenizer, fields, fieldOrder, isDoWZeroBased);
    },

    process(expr: string): ReturnType<ScheduleParser['process']> {
      const trimmedExpr = expr.trim();

      // handle macro validation
      if (trimmedExpr.startsWith('@') && macros) {
        // it's complete
        if (trimmedExpr in macros) {
          const normalized = normalizeExpression(expr, macros, tokenizer, fields, fieldOrder, isDoWZeroBased);

          return {
            descriptor: describeSegments(normalized.expressions),
            generator: iterateSchedule(
              macros[trimmedExpr],
              Temporal.Now.plainDateTimeISO(),
              fields,
              fieldOrder,
              tokenizer,
              isDoWZeroBased,
            ),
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
      const normalizedTokens = applyAliases(tokenizer(trimmedExpr), fields);
      const error: FieldName[] = [];

      for (const [token, v] of Object.entries(normalizedTokens)) {
        const fieldName = token as FieldName;
        const rule = rules[fieldName];

        if (!rule) {
          continue;
        }

        const node = parseExpression(v.value);
        const errors = node
          ? validateExpression(fieldName, node, rule)
          : [{ field: fieldName, reason: 'malformed' as const, token: v.value }];

        if (errors.length > 0) {
          error.push(fieldName);
        }
      }

      if (error.length > 0) {
        return {
          error,
          normal:
            normalizeExpression(trimmedExpr, macros, tokenizer, fields, fieldOrder, isDoWZeroBased).value ===
            trimmedExpr,
          status: 'invalid',
          tokens,
        };
      }

      const availableTokens = Object.keys(normalizedTokens).length;
      const requiredFields = Object.entries(fields).filter(f => !f[1].optional).length;

      if (availableTokens < requiredFields) {
        return {
          error: [],
          normal:
            normalizeExpression(trimmedExpr, macros, tokenizer, fields, fieldOrder, isDoWZeroBased).value ===
            trimmedExpr,
          status: 'incomplete',
          tokens,
        };
      }

      const rawTokens = trimmedExpr.split(/\s+/).filter(Boolean).length;

      if (rawTokens > fieldOrder.length) {
        return {
          error: [],
          normal:
            normalizeExpression(trimmedExpr, macros, tokenizer, fields, fieldOrder, isDoWZeroBased).value ===
            trimmedExpr,
          status: 'invalid',
          tokens,
        };
      }

      // Normalize once: both the `normal` flag and the descriptor need it, and
      // it is the most expensive step after `cronstrue`.
      const normalized = normalizeExpression(trimmedExpr, macros, tokenizer, fields, fieldOrder, isDoWZeroBased);
      const normal = normalized.value === trimmedExpr;

      try {
        return {
          descriptor: describeSegments(normalized.expressions),
          generator: iterateSchedule(
            trimmedExpr,
            Temporal.Now.plainDateTimeISO(),
            fields,
            fieldOrder,
            tokenizer,
            isDoWZeroBased,
          ),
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
  };
}
