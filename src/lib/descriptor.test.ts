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
  const tokens = tokenizer(expr);

  return Object.keys(tokens).reduce((acc, curr) => {
    acc[curr as FieldName] = parseExpression(tokens[curr as keyof typeof tokens]?.value ?? '');

    return acc;
  }, {} as Partial<Record<FieldName, Expression>>);
}

describe('describe -> time only', () => {
  it.for([['* * *', 'Every second'], ['0 * *', 'At the start of every minute'], ['0 0 *', 'At the start of every hour'], ['1 * *', 'Second 1 at every minute'], ['* 5 *', 'Every second at minute 5'], ['* * 5', 'Every second at hour 5'], ['1 * 5', 'Second 1 at every minute at hour 5'], ['* * 12', 'Every second at hour 12'], ['0 5 *', 'Minute 5 at every hour'], ['0 0 12', 'At noon'], ['0 0 0', 'At midnight'], ['3-5 * *', 'Seconds 3 through 5 at every minute'], ['* 10-20 *', 'Every second at minutes 10 through 20'], ['* * 9-17', 'Every second at hours 9 through 17']
  ])('should describe \'%s\' as \'%s\'', ([test, expected]) => {
    const expr = getExpression(test);

    const result = describeExpression(expr);

    expect(result).toBe(expected);
  })
});
