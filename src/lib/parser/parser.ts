import type {
  AliasExpression,
  DayOfWeekExpression,
  FieldNode,
  NumericExpression,
  WildcardExpression,
} from '@/types/lexer';

const NUMERIC_PATTERN = /^\d+$/;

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

function parseNthExpression(expr: string): DayOfWeekExpression | undefined {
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

export function parseToken(expr: string): FieldNode | undefined {
  return (
    parseNthExpression(expr) ??
    parseWildcardExpression(expr) ??
    parseNumericExpression(expr) ??
    parseDayAlias(expr) ??
    parseMonthAlias(expr)
  );
}
