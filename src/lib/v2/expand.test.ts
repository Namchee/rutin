import { describe, expect, it } from 'vitest';
import { expandValues } from './expand';
import { parseExpression } from './parser';

const MINUTE = { max: 59, min: 0 };

function expand(expr: string, bounds = MINUTE): number[] | undefined {
  const node = parseExpression(expr);

  if (!node) {
    throw new Error(`Expected "${expr}" to parse`);
  }

  return expandValues(node, bounds);
}

describe('expandValues', () => {
  it('expands a wildcard to the whole field', () => {
    expect(expand('*')).toEqual(Array.from({ length: 60 }, (_, idx) => idx));
  });

  it('expands a numeric', () => {
    expect(expand('30')).toEqual([30]);
  });

  it('expands a range', () => {
    expect(expand('10-13')).toEqual([10, 11, 12, 13]);
  });

  it('expands an inclusive range over the whole field', () => {
    expect(expand('0-59')).toHaveLength(60);
  });

  it('expands a wildcard step from the field minimum', () => {
    expect(expand('*/20')).toEqual([0, 20, 40]);
  });

  it('expands a numeric step upwards from the numeric', () => {
    expect(expand('5/20')).toEqual([5, 25, 45]);
  });

  it('expands a range step inside the range only', () => {
    expect(expand('10-20/4')).toEqual([10, 14, 18]);
  });

  it('unions and de-duplicates a list', () => {
    expect(expand('1,1,3,10-12')).toEqual([1, 3, 10, 11, 12]);
  });

  it('expands a step nested in a list', () => {
    expect(expand('0,*/30')).toEqual([0, 30]);
  });

  it.each([
    'L',
    'LW',
    '15W',
    'L-3',
    '1L',
    '5#3',
    '@daily',
    '1,L',
  ])('returns undefined for %s', expr => {
    expect(expand(expr)).toBeUndefined();
  });

  it('returns undefined for a zero step instead of looping forever', () => {
    expect(expand('*/0')).toBeUndefined();
  });

  it('honours the bounds of the field it is given', () => {
    expect(expand('*', { max: 7, min: 1 })).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
