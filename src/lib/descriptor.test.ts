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
  it.for([
    ['* * *', 'Every second'],
    ['0 * *', 'At the start of every minute'],
    ['0 0 *', 'At the start of every hour'],
    ['1 * *', 'Second 1 at every minute'],
    ['* 5 *', 'Every second at minute 5'],
    ['* * 5', 'Every second at hour 5'],
    ['1 * 5', 'Second 1 at every minute at hour 5'],
    ['* * 12', 'Every second at hour 12'],
    ['0 5 *', 'At the start of minute 5 of every hour'],
    ['0 0 12', 'At noon'],
    ['0 0 0', 'At midnight'],
    ['3-5 * *', 'Seconds 3 through 5 at every minute'],
    ['* 10-20 *', 'Every second at minutes 10 through 20'],
    ['* * 9-17', 'Every second at hours 9 through 17'],
    ['3 5 *', 'Second 3 at minute 5'],
    ['3 * 5', 'Second 3 at every minute at hour 5'],
    ['* 3 5', 'Every second at minute 3 at hour 5'],
    ['3-5 * 10-12', 'Seconds 3 through 5 at every minute at hours 10 through 12'],
    ['*/5 * *', 'Every 5th second'],
    ['0 */5 *', 'At the start of every 5th minute'],
    ['0 10-20 *', 'At the start of each minute from 10 through 20'],
    ['0 * 5', 'At the start of every minute at hour 5'],
    ['0 */5 5', 'At the start of every 5th minute at hour 5'],
    ['0 0 */5', 'At the start of every 5th hour'],
    ['0 0 */2', 'At the start of every 2nd hour'],
    ['0 0 9-17', 'At the start of each hour from 9 through 17'],
    ['0 30 9-17', 'At the start of minute 30 at hours 9 through 17'],
    ['0 */15 9-17', 'At the start of every 15th minute at hours 9 through 17'],
    ['1,2,3 * *', 'At second 1, 2, and 3 at every minute'],
    ['1,2 * *', 'At second 1 and 2 at every minute'],
    ['1,2,3,4 * *', 'At second 1, 2, 3, and 4 at every minute'],
    ['* 1,2,3 *', 'Every second at minute 1, 2, and 3'],
    ['* * 1,2', 'Every second at hour 1 and 2'],
    ['0 0 9,12,18', 'At 09:00, noon, and 18:00'],
  ])('should describe \'%s\' as \'%s\'', ([test, expected]) => {
    const expr = getExpression(test);

    const result = describeExpression(expr);

    expect(result).toBe(expected);
  });
});

describe('describe -> ordinals', () => {
  it.for([
    ['*/5 * *', 'Every 5th second'],
    ['*/2 * *', 'Every 2nd second'],
    // this is ridiculous, but we need to test 1st
    ['*/1 * *', 'Every 1st second'],
    ['*/11 * *', 'Every 11th second'],
    ['*/12 * *', 'Every 12th second'],
    ['*/13 * *', 'Every 13th second'],
    ['*/21 * *', 'Every 21st second'],
  ])('should describe \'%s\' as \'%s\'', ([test, expected]) => {
    const expr = getExpression(test);

    const result = describeExpression(expr);

    expect(result).toBe(expected);
  });
})
