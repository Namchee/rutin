import { describe, expect, it } from 'vitest';
import type { Expression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

import { describe as describeExpression } from './descriptor';
import { parseExpression } from './expression';

// quartz tokenizer, generic but complete
function tokenizer(expr: string) {
  const tokens = Array.from(expr.trim().matchAll(/\S+/g), match => ({
    position: [match.index, match.index + match[0].length] as [number, number],
    value: match[0],
  }));

  if (tokens.length === 6) {
    return {
      dayOfMonth: tokens[3],
      dayOfWeek: tokens[5],
      hour: tokens[2],
      minute: tokens[1],
      month: tokens[4],
      second: tokens[0],
    };
  }

  return {
    dayOfMonth: tokens[3],
    dayOfWeek: tokens[5],
    hour: tokens[2],
    minute: tokens[1],
    month: tokens[4],
    second: tokens[0],
    year: tokens[6],
  };
}

function getExpression(expr: string): Partial<Record<FieldName, Expression>> {
  const tokens = tokenizer('* * *');

  return Object.keys(tokens).reduce((acc, curr) => {
    acc[curr as FieldName] = parseExpression(tokens[curr as keyof typeof tokens]?.value ?? '');

    return acc;
  }, {} as Partial<Record<FieldName, Expression>>);
}

describe('describe -> time only', () => {
  it('should output every second', () => {
    const expr = getExpression('* * *');

    const result = describeExpression(expr);

    expect(result).toBe('Every second');
  });
});
