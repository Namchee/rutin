import { describe, expect, it } from 'vitest';
import type { FieldNode } from '@/types/lexer';
import { parseExpression } from './parser';
import { BaseFieldRules, validate, validateField } from './validator';

const SECOND_RULE = BaseFieldRules.second as NonNullable<typeof BaseFieldRules.second>;

function parse(expr: string): FieldNode {
  const node = parseExpression(expr);

  if (!node) {
    throw new Error(`Expected "${expr}" to parse`);
  }

  return node;
}

function reasonsFor(expr: string): string[] {
  return validateField('second', parse(expr), SECOND_RULE).map(error => error.reason);
}

describe('validateField: second', () => {
  it.each(['0', '1', '30', '59'])('accepts numeric %s', expr => {
    expect(reasonsFor(expr)).toEqual([]);
  });

  it.each(['*', '?', '*/5', '0/15', '10-20/2', '0-59', '0,30,59'])('accepts %s', expr => {
    expect(reasonsFor(expr)).toEqual([]);
  });

  it.each(['60', '99'])('rejects %s as out of range', expr => {
    expect(reasonsFor(expr)).toEqual(['outOfRange']);
  });

  it('rejects bounds violations nested in compound expressions', () => {
    expect(reasonsFor('0-60')).toEqual(['outOfRange']);
    expect(reasonsFor('60/5')).toEqual(['outOfRange']);
    expect(reasonsFor('0,60')).toEqual(['outOfRange']);
  });

  it('rejects descending ranges', () => {
    expect(reasonsFor('30-10')).toEqual(['malformed']);
  });

  it('rejects a zero step', () => {
    expect(reasonsFor('0/0')).toEqual(['malformed']);
  });

  it.each(['@daily', 'MON', '1#2', '15W', '6L', 'L', 'L-3'])('rejects %s as unsupported', expr => {
    expect(reasonsFor(expr)).toEqual(['unsupported']);
  });

  it('rejects unsupported nodes nested in a multi expression', () => {
    expect(reasonsFor('0,@daily')).toEqual(['unsupported']);
  });
});

describe('validate', () => {
  it('validates a rule that is defined', () => {
    expect(validate({ expression: parse('59'), field: 'second' })).toEqual([]);
  });

  it('reports fields without a rule instead of trusting them', () => {
    expect(validate({ expression: parse('30'), field: 'minute' })).toMatchObject([
      { field: 'minute', reason: 'missingRule' },
    ]);
  });
});
