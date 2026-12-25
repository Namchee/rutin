/**
 * The expression language: turning a single field token into an AST, and
 * turning that AST back into the values it selects.
 *
 * Nothing in this file knows about dialects. Bounds, legal node kinds and
 * firing rules live in `validator.ts` and in each dialect definition.
 */

import type {
  AliasExpression,
  DOWExpression,
  FieldNode,
  LastDayExpression,
  LastDOWExpression,
  LastOffsetExpression,
  MacroExpression,
  MultiExpression,
  NearestWeekdayExpression,
  NumericExpression,
  RangeExpression,
  RangeOperand,
  StepExpression,
  WildcardExpression,
} from '@/types/lexer';

const NUMERIC_PATTERN = /^\d+$/;
const NEAREST_WEEKDAY_PATTERN = /^\d+W$/;
const LAST_DOW_PATTERN = /^\d+L$/;
const LAST_OFFSET_PATTERN = /^L-\d+$/;

export const DAY_ALIAS = {
  fri: 6,
  mon: 2,
  sat: 7,
  sun: 1,
  thu: 5,
  tue: 3,
  wed: 4,
};

export const MONTH_ALIAS = {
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

const ALLOWED_MACROS = [
  '@annually',
  '@daily',
  '@hourly',
  '@midnight',
  '@monthly',
  '@weekly',
  '@yearly',
  'daily',
  'hourly',
  'minutely',
  'monthly',
  'quarterly',
  'semianually',
  'weekly',
  'yearly',
];

const DAY_SPELLINGS: Record<string, keyof typeof DAY_ALIAS> = {
  fri: 'fri',
  friday: 'fri',
  mon: 'mon',
  monday: 'mon',
  sat: 'sat',
  saturday: 'sat',
  sun: 'sun',
  sunday: 'sun',
  thu: 'thu',
  thur: 'thu',
  thurs: 'thu',
  thursday: 'thu',
  tue: 'tue',
  tues: 'tue',
  tuesday: 'tue',
  wed: 'wed',
  wednesday: 'wed',
};

const MONTH_SPELLINGS: Record<string, keyof typeof MONTH_ALIAS> = {
  apr: 'apr',
  april: 'apr',
  aug: 'aug',
  august: 'aug',
  dec: 'dec',
  december: 'dec',
  feb: 'feb',
  february: 'feb',
  jan: 'jan',
  january: 'jan',
  jul: 'jul',
  july: 'jul',
  jun: 'jun',
  june: 'jun',
  mar: 'mar',
  march: 'mar',
  may: 'may',
  nov: 'nov',
  november: 'nov',
  oct: 'oct',
  october: 'oct',
  sep: 'sep',
  sept: 'sep',
  september: 'sep',
};

function parseWildcardExpression(expr: string): WildcardExpression | undefined {
  if (expr === '*') {
    return {
      kind: '*',
      raw: expr,
      type: 'wildcard',
    };
  }

  if (expr === '?') {
    return {
      kind: '?',
      raw: expr,
      type: 'wildcard',
    };
  }

  return undefined;
}

function parseNumericExpression(expr: string): NumericExpression | undefined {
  if (NUMERIC_PATTERN.test(expr)) {
    return {
      raw: expr,
      type: 'numeric',
      value: Number(expr),
    };
  }

  return undefined;
}

function parseAliasIn(
  table: Record<string, number>,
  spellings: Record<string, string>,
  expr: string,
): AliasExpression | undefined {
  const lower = expr.toLowerCase();
  if (!Object.hasOwn(spellings, lower)) {
    return undefined;
  }

  const name = spellings[lower];
  const value = table[name];
  if (value === undefined) {
    return undefined;
  }

  return {
    raw: expr,
    type: 'alias',
    value: value,
  };
}

function parseDayAlias(expr: string): AliasExpression | undefined {
  return parseAliasIn(DAY_ALIAS, DAY_SPELLINGS, expr);
}

function parseMonthAlias(expr: string): AliasExpression | undefined {
  return parseAliasIn(MONTH_ALIAS, MONTH_SPELLINGS, expr);
}

function parseNthExpression(expr: string): DOWExpression | undefined {
  const tokens = expr.split('#');
  if (tokens.length !== 2) {
    return undefined;
  }

  const dow = parseNumericExpression(tokens[0]);
  const nth = parseNumericExpression(tokens[1]);

  if (!dow || !nth) {
    return undefined;
  }

  return {
    dow: dow,
    nth: nth,
    raw: expr,
    type: 'dayOfWeek',
  };
}

function parseLastDayExpression(expr: string): LastDayExpression | undefined {
  if (expr === 'L') {
    return {
      kind: 'day',
      raw: expr,
      type: 'lastDay',
    };
  }

  if (expr === 'LW') {
    return {
      kind: 'weekday',
      raw: expr,
      type: 'lastDay',
    };
  }

  return undefined;
}

function parseNearestWeekdayExpression(expr: string): NearestWeekdayExpression | undefined {
  if (NEAREST_WEEKDAY_PATTERN.test(expr)) {
    const child = parseNumericExpression(expr.slice(0, -1));

    if (!child) {
      return undefined;
    }

    return {
      raw: expr,
      type: 'nearestWeekday',
      value: child,
    };
  }

  return undefined;
}

function parseLastDOWExpression(expr: string): LastDOWExpression | undefined {
  if (LAST_DOW_PATTERN.test(expr)) {
    const child = parseNumericExpression(expr.slice(0, -1));

    if (!child) {
      return undefined;
    }

    return {
      dow: child,
      raw: expr,
      type: 'lastDayOfWeek',
    };
  }

  return undefined;
}

function parseLastOffsetExpression(expr: string): LastOffsetExpression | undefined {
  if (LAST_OFFSET_PATTERN.test(expr)) {
    const child = parseNumericExpression(expr.slice(2));

    if (!child) {
      return undefined;
    }

    return {
      raw: expr,
      type: 'lastOffset',
      value: child,
    };
  }

  return undefined;
}

function parseRangeOperand(expr: string): RangeOperand | undefined {
  return parseNumericExpression(expr) ?? parseDayAlias(expr) ?? parseMonthAlias(expr);
}

function parseRangeExpression(expr: string): RangeExpression | undefined {
  const tokens = expr.split('-');
  if (tokens.length !== 2) {
    return undefined;
  }

  const min = parseRangeOperand(tokens[0]);
  const max = parseRangeOperand(tokens[1]);

  if (!min || !max) {
    return undefined;
  }

  return {
    max: max,
    min: min,
    raw: expr,
    type: 'range',
  };
}

function parseStepExpression(expr: string): StepExpression | undefined {
  const tokens = expr.split('/');
  if (tokens.length !== 2) {
    return;
  }

  const child =
    parseRangeExpression(tokens[0]) ??
    parseNumericExpression(tokens[0]) ??
    parseWildcardExpression(tokens[0]);
  const step = parseNumericExpression(tokens[1]);

  if (!child || !step) {
    return;
  }

  return {
    raw: expr,
    step: step,
    type: 'step',
    value: child,
  };
}

function parseMultiExpression(expr: string): MultiExpression | undefined {
  const tokens = expr.split(',');
  // probably not a multi
  if (tokens.length <= 1) {
    return undefined;
  }

  const exprs = tokens.map(token => parseExpression(token));
  if (exprs.some(expr => expr === undefined || isMultiExpression(expr))) {
    return undefined;
  }

  return {
    raw: expr,
    type: 'multi',
    value: exprs as Exclude<FieldNode, MultiExpression>[],
  };
}

function parseMacroExpression(expr: string): MacroExpression | undefined {
  if (ALLOWED_MACROS.includes(expr)) {
    return {
      raw: expr,
      type: 'macro',
    };
  }

  return undefined;
}

function parseUncached(expr: string): FieldNode | undefined {
  return (
    parseMacroExpression(expr) ??
    parseMultiExpression(expr) ??
    parseNearestWeekdayExpression(expr) ??
    parseLastDOWExpression(expr) ??
    parseLastOffsetExpression(expr) ??
    parseLastDayExpression(expr) ??
    parseNthExpression(expr) ??
    parseWildcardExpression(expr) ??
    parseNumericExpression(expr) ??
    parseDayAlias(expr) ??
    parseStepExpression(expr) ??
    parseRangeExpression(expr) ??
    parseMonthAlias(expr)
  );
}

const CACHE_LIMIT = 512;
const cache = new Map<string, FieldNode | undefined>();

export function parseExpression(expr: string): FieldNode | undefined {
  if (cache.has(expr)) {
    return cache.get(expr);
  }

  const node = parseUncached(expr);

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;

    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }

  cache.set(expr, node);

  return node;
}

/*
 * Expansion: what values does a parsed expression select?
 */

export interface NumericBounds {
  /** Inclusive upper bound of the field. */
  max: number;
  /** Inclusive lower bound of the field. */
  min: number;
}

function addRange(out: Set<number>, from: number, to: number): void {
  for (let value = from; value <= to; value++) {
    out.add(value);
  }
}

function collect(node: FieldNode, bounds: NumericBounds, out: Set<number>): boolean {
  switch (node.type) {
    case 'wildcard':
      addRange(out, bounds.min, bounds.max);

      return true;

    case 'alias':
    case 'numeric':
      out.add(node.value);

      return true;

    case 'range':
      addRange(out, node.min.value, node.max.value);

      return true;

    case 'step': {
      const step = node.step.value;
      // A zero step never advances.
      if (step <= 0) {
        return false;
      }

      // `*/n` walks the whole field, `a/n` walks from `a` upwards, and
      // `a-b/n` walks only inside the range.
      let from = bounds.min;
      let to = bounds.max;

      if (isRangeExpression(node.value)) {
        from = node.value.min.value;
        to = node.value.max.value;
      } else if (isNumericExpression(node.value)) {
        from = node.value.value;
      }

      for (let value = from; value <= to; value += step) {
        out.add(value);
      }

      return true;
    }

    case 'multi':
      return node.value.every(child => collect(child, bounds, out));

    default:
      // Day-of-month and day-of-week specials do not expand.
      return false;
  }
}

/**
 * Expand an expression into the sorted, de-duplicated values it selects.
 *
 * @param {FieldNode} node Parsed expression
 * @param {NumericBounds} bounds Bounds of the field the expression belongs to
 * @returns {number[] | undefined} Selected values, or `undefined` when the
 * expression does not expand to a plain numeric set (specials, macros, ...).
 */
export function expandValues(node: FieldNode, bounds: NumericBounds): number[] | undefined {
  const values = new Set<number>();

  if (!collect(node, bounds, values)) {
    return undefined;
  }

  return [...values].sort((a, b) => a - b);
}


function hasType<T extends string>(value: unknown, type: T): value is { type: T } {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === type;
}

export function isWildcardExpression(value: unknown): value is WildcardExpression {
  return hasType(value, 'wildcard');
}

export function isNumericExpression(value: unknown): value is NumericExpression {
  return hasType(value, 'numeric');
}

export function isAliasExpression(value: unknown): value is AliasExpression {
  return hasType(value, 'alias');
}

export function isRangeExpression(value: unknown): value is RangeExpression {
  return hasType(value, 'range');
}

export function isStepExpression(value: unknown): value is StepExpression {
  return hasType(value, 'step');
}

export function isMultiExpression(value: unknown): value is MultiExpression {
  return hasType(value, 'multi');
}

export function isLastDayExpression(value: unknown): value is LastDayExpression {
  return hasType(value, 'lastDay');
}

export function isNearestWeekdayExpression(value: unknown): value is NearestWeekdayExpression {
  return hasType(value, 'nearestWeekday');
}

export function isLastDOWExpression(value: unknown): value is LastDOWExpression {
  return hasType(value, 'lastDayOfWeek');
}

export function isLastOffsetExpression(value: unknown): value is LastOffsetExpression {
  return hasType(value, 'lastOffset');
}

export function isDOWExpression(value: unknown): value is DOWExpression {
  return hasType(value, 'dayOfWeek');
}

export function isMacroExpression(value: unknown): value is MacroExpression {
  return hasType(value, 'macro');
}
