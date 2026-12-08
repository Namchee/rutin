import { describe, expect, it } from 'vitest';

import { DAY_ALIAS, MONTH_ALIAS, parseDayAlias, parseExpression, parseMonthAlias } from './parser';

describe('alias tables', () => {
  it('has no entry that is a prefix of another', () => {
    for (const table of [DAY_ALIAS, MONTH_ALIAS]) {
      const names = Object.keys(table);
      for (const a of names) {
        for (const b of names) {
          if (a !== b) {
            expect(b.startsWith(a)).toBe(false);
          }
        }
      }
    }
  });
});

describe('day aliases', () => {
  it.each<[string, string, number]>([
    // one-based, Sunday = 1
    ['SUN', 'sun', 1],
    ['MON', 'mon', 2],
    ['TUE', 'tue', 3],
    ['WED', 'wed', 4],
    ['THU', 'thu', 5],
    ['FRI', 'fri', 6],
    ['SAT', 'sat', 7],
  ])('resolves %s to %i', (expr, value, numeric) => {
    expect(parseDayAlias(expr)).toEqual({ numeric, raw: expr, type: 'alias', value });
  });

  it('is case-insensitive and keeps the raw spelling', () => {
    expect(parseDayAlias('Monday')).toMatchObject({ numeric: 2, raw: 'Monday', value: 'mon' });
    expect(parseDayAlias('fri')).toMatchObject({ numeric: 6, value: 'fri' });
  });

  it('accepts full spellings', () => {
    expect(parseDayAlias('SUNDAY')?.numeric).toBe(1);
    expect(parseDayAlias('THURSDAY')?.numeric).toBe(5);
  });

  it('accepts non-prefix abbreviations', () => {
    expect(parseDayAlias('TUES')?.numeric).toBe(3);
    expect(parseDayAlias('THUR')?.numeric).toBe(5);
  });

  it('rejects unknown names and numerics', () => {
    expect(parseDayAlias('FOO')).toBeUndefined();
    expect(parseDayAlias('')).toBeUndefined();
    expect(parseDayAlias('1')).toBeUndefined();
  });
});

describe('month aliases', () => {
  it.each<[string, string, number]>([
    ['JAN', 'jan', 1],
    ['FEB', 'feb', 2],
    ['MAR', 'mar', 3],
    ['APR', 'apr', 4],
    ['MAY', 'may', 5],
    ['JUN', 'jun', 6],
    ['JUL', 'jul', 7],
    ['AUG', 'aug', 8],
    ['SEP', 'sep', 9],
    ['OCT', 'oct', 10],
    ['NOV', 'nov', 11],
    ['DEC', 'dec', 12],
  ])('resolves %s to %i', (expr, value, numeric) => {
    expect(parseMonthAlias(expr)).toEqual({ numeric, raw: expr, type: 'alias', value });
  });

  it('accepts full and partial spellings', () => {
    expect(parseMonthAlias('SEPTEMBER')?.numeric).toBe(9);
    expect(parseMonthAlias('Sept')?.numeric).toBe(9);
    expect(parseMonthAlias('JUNE')?.numeric).toBe(6);
    expect(parseMonthAlias('July')?.numeric).toBe(7);
  });

  it('rejects unknown names', () => {
    expect(parseMonthAlias('JANU')).toBeUndefined();
    expect(parseMonthAlias('MOO')).toBeUndefined();
  });
});

describe('parseToken', () => {
  it('parses wildcards', () => {
    expect(parseExpression('*')).toMatchObject({ kind: '*', type: 'wildcard' });
    expect(parseExpression('?')).toMatchObject({ kind: '?', type: 'wildcard' });
  });

  it('parses numerics only as whole tokens', () => {
    expect(parseExpression('15')).toMatchObject({ type: 'numeric', value: 15 });
    expect(parseExpression('0')).toMatchObject({ type: 'numeric', value: 0 });
  });

  it('parses names as aliases', () => {
    expect(parseExpression('MON')).toMatchObject({ numeric: 2, type: 'alias' });
    expect(parseExpression('DEC')).toMatchObject({ numeric: 12, type: 'alias' });
  });

  it('leaves compound and special tokens to the caller', () => {
    for (const expr of ['1-5', '*/5', '1,3,5', 'L', 'LW', '15W', '6L', 'L-3', '5#3', '']) {
      expect(parseExpression(expr)).toBeUndefined();
    }
  });
});
