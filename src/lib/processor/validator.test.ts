import { describe, expect, it } from 'vitest';
import type { FieldNode } from '@/types/lexer';
import { parseExpression } from './expression';
import {
  BASIC_NODES,
  DAY_OF_MONTH_NODES,
  DAY_OF_WEEK_NODES,
  type FieldRule,
  LAST_DAY_ONLY,
  ONLY_STAR,
  STAR_OR_QUESTION,
  validateField,
  validateToken,
} from './validator';

const SECOND: FieldRule = { allow: BASIC_NODES, max: 59, min: 0 };

const DOM: FieldRule = {
  allow: DAY_OF_MONTH_NODES,
  max: 31,
  min: 1,
  wildcardKinds: STAR_OR_QUESTION,
};

const DOW: FieldRule = {
  allow: DAY_OF_WEEK_NODES,
  lastDayKinds: LAST_DAY_ONLY,
  max: 7,
  min: 0,
  wildcardKinds: STAR_OR_QUESTION,
};

function reasons(field: 'second' | 'dayOfMonth' | 'dayOfWeek', token: string): string[] {
  const rule = field === 'second' ? SECOND : field === 'dayOfMonth' ? DOM : DOW;

  return validateToken(field, token, rule).map(error => error.reason);
}

describe('validateToken: bounds', () => {
  it.each(['0', '1', '30', '59'])('accepts numeric %s', token => {
    expect(reasons('second', token)).toEqual([]);
  });

  it.each(['*', '*/5', '0/15', '10-20/2', '0-59', '0,30,59'])('accepts %s', token => {
    expect(reasons('second', token)).toEqual([]);
  });

  it.each(['60', '99'])('rejects %s as out of range', token => {
    expect(reasons('second', token)).toEqual(['outOfRange']);
  });

  it('rejects bounds violations nested in compound expressions', () => {
    expect(reasons('second', '0-60')).toEqual(['outOfRange']);
    expect(reasons('second', '60/5')).toEqual(['outOfRange']);
    expect(reasons('second', '0,60')).toEqual(['outOfRange']);
  });

  it('rejects descending ranges', () => {
    expect(reasons('second', '30-10')).toEqual(['malformed']);
  });

  it('rejects a zero step', () => {
    expect(reasons('second', '0/0')).toEqual(['malformed']);
  });

  it('reports tokens that do not parse as malformed', () => {
    expect(reasons('second', 'x')).toEqual(['malformed']);
    expect(reasons('second', '1,,2')).toEqual(['malformed']);
  });
});

describe('validateToken: dialect gating', () => {
  it.each([
    '@daily',
    'MON',
    '1#2',
    '15W',
    '6L',
    'L',
    'L-3',
  ])('rejects %s in a plain field', token => {
    expect(reasons('second', token)).toEqual(['unsupported']);
  });

  it('rejects unsupported nodes nested in a multi expression', () => {
    expect(reasons('second', '0,@daily')).toEqual(['unsupported']);
  });

  it.each(['L', 'LW', '15W', 'L-3', '1-31', '?'])('accepts %s in day-of-month', token => {
    expect(reasons('dayOfMonth', token)).toEqual([]);
  });

  it.each(['L', '1L', '5#3', 'L-3', 'MON-FRI', '?'])('accepts %s in day-of-week', token => {
    expect(reasons('dayOfWeek', token)).toEqual([]);
  });

  it('rejects LW in day-of-week, which has no meaning there', () => {
    expect(reasons('dayOfWeek', 'LW')).toEqual(['unsupported']);
  });

  it('rejects day-of-week syntax in day-of-month', () => {
    expect(reasons('dayOfMonth', '5#3')).toEqual(['unsupported']);
    expect(reasons('dayOfMonth', '6L')).toEqual(['unsupported']);
  });

  it('bounds the operands of special nodes', () => {
    expect(reasons('dayOfMonth', '32W')).toEqual(['outOfRange']);
    expect(reasons('dayOfMonth', 'L-31')).toEqual(['outOfRange']);
    expect(reasons('dayOfWeek', '8L')).toEqual(['outOfRange']);
  });

  it('bounds the occurrence count of a day-of-week node', () => {
    expect(reasons('dayOfWeek', '5#5')).toEqual([]);
    expect(reasons('dayOfWeek', '5#6')).toEqual(['outOfRange']);
    expect(reasons('dayOfWeek', '5#0')).toEqual(['outOfRange']);
  });

  it('honours wildcardKinds', () => {
    const starOnly: FieldRule = { allow: DAY_OF_MONTH_NODES, max: 31, min: 1 };

    expect(validateToken('dayOfMonth', '?', starOnly)).toMatchObject([{ reason: 'unsupported' }]);
    expect(validateToken('dayOfMonth', '*', starOnly)).toEqual([]);
    expect(ONLY_STAR.has('*')).toBe(true);
  });

  it('rejects a step over a ? wildcard', () => {
    expect(reasons('dayOfMonth', '?/5')).toEqual(['malformed']);
  });
});

function parse(token: string): FieldNode {
  const node = parseExpression(token);

  if (!node) {
    throw new Error(`Expected "${token}" to parse`);
  }

  return node;
}

describe('validateField', () => {
  it('accepts a valid node', () => {
    expect(validateField('second', parse('59'), SECOND)).toEqual([]);
  });

  it('reports the raw token and offending node', () => {
    expect(validateField('second', parse('0,60'), SECOND)).toMatchObject([
      { field: 'second', node: { type: 'numeric', value: 60 }, reason: 'outOfRange', token: '60' },
    ]);
  });
});
