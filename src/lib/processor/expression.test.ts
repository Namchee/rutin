import { describe, expect, it } from 'vitest';
import { DAY_ALIAS, expandValues, MONTH_ALIAS, parseExpression } from './expression';

const CRON_MACROS = [
  '@annually',
  '@daily',
  '@hourly',
  '@midnight',
  '@monthly',
  '@weekly',
  '@yearly',
];

const SYSTEMD_MACROS = [
  'daily',
  'hourly',
  'minutely',
  'monthly',
  'quarterly',
  'semianually',
  'weekly',
  'yearly',
];

const DAY_ALIASES: [string, number][] = [
  ['SUN', 1],
  ['MON', 2],
  ['TUE', 3],
  ['WED', 4],
  ['THU', 5],
  ['FRI', 6],
  ['SAT', 7],
];

const MONTH_ALIASES: [string, number][] = [
  ['JAN', 1],
  ['FEB', 2],
  ['MAR', 3],
  ['APR', 4],
  ['MAY', 5],
  ['JUN', 6],
  ['JUL', 7],
  ['AUG', 8],
  ['SEP', 9],
  ['OCT', 10],
  ['NOV', 11],
  ['DEC', 12],
];

describe('parseExpression', () => {
  describe('Macro expression', () => {
    it('should parse allowed CRON macro expression', () => {
      const expr = '@daily';

      const result = parseExpression(expr);

      expect(result).toBeDefined();
      expect(result?.type).toBe('macro');
      expect(result?.raw).toBe('@daily');
    });

    it('should parse allowed systemd macro expression', () => {
      const expr = 'daily';

      const result = parseExpression(expr);

      expect(result).toBeDefined();
      expect(result?.type).toBe('macro');
      expect(result?.raw).toBe('daily');
    });

    it('should not parse unknown macros', () => {
      const expr = 'harian';

      const result = parseExpression(expr);

      expect(result).not.toBeDefined();
    });

    it.each(CRON_MACROS)('should parse every CRON macro: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'macro' });
    });

    it.each(SYSTEMD_MACROS)('should parse every systemd macro: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'macro' });
    });

    it.each([
      '@harian',
      'DAILY',
      '@Daily',
      '$daily',
      'daily!',
      ' daily',
      'daily ',
    ])('should not parse invalid macros: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Wildcard expression', () => {
    it('should parse the any wildcard', () => {
      const expr = '*';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ kind: '*', raw: expr, type: 'wildcard' });
    });

    it('should parse the no specific value wildcard', () => {
      const expr = '?';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ kind: '?', raw: expr, type: 'wildcard' });
    });

    it.each(['**', '?*', '* *'])('should not parse invalid wildcards: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Numeric expression', () => {
    it('should parse a numeric expression', () => {
      const expr = '15';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'numeric', value: 15 });
    });

    it('should parse zero', () => {
      const expr = '0';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'numeric', value: 0 });
    });

    it('should keep the raw spelling of leading zeroes', () => {
      const expr = '007';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: '007', type: 'numeric', value: 7 });
    });

    it.each(['-1', '1.5', '1a', 'a1'])('should not parse non integer numerics: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Alias expression', () => {
    it.each(DAY_ALIASES)('should parse the %s day alias', (expr, value) => {
      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'alias', value });
    });

    it.each(MONTH_ALIASES)('should parse the %s month alias', (expr, value) => {
      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'alias', value });
    });

    it.each<[string, number]>([
      ['mon', 2],
      ['Monday', 2],
      ['MONDAY', 2],
      ['january', 1],
    ])('should parse aliases case insensitively while keeping the raw spelling: %s', (expr, value) => {
      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'alias', value });
    });

    it.each<[string, number]>([
      ['THUR', 5],
      ['THURS', 5],
      ['TUES', 3],
      ['SEPT', 9],
      ['JUNE', 6],
    ])('should parse non prefix abbreviations: %s', (expr, value) => {
      const result = parseExpression(expr);

      expect(result).toMatchObject({ raw: expr, type: 'alias', value });
    });

    it.each([
      'FOO',
      'JANU',
      'MOO',
      'TU',
      'JANX',
      'MOND',
    ])('should not parse unknown aliases: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Range expression', () => {
    it('should parse a range expression', () => {
      const expr = '1-5';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        max: { type: 'numeric', value: 5 },
        min: { type: 'numeric', value: 1 },
        raw: expr,
        type: 'range',
      });
    });

    it('should parse a range spanning the full minute domain', () => {
      const expr = '0-59';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        max: { type: 'numeric', value: 59 },
        min: { type: 'numeric', value: 0 },
        raw: expr,
        type: 'range',
      });
    });

    it('should leave bound ordering to the validator', () => {
      const expr = '5-1';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        max: { value: 1 },
        min: { value: 5 },
        type: 'range',
      });
    });

    it.each([
      '1-',
      '-5',
      '1-5-7',
      '1--5',
      '1 -5',
      '~5',
    ])('should not parse malformed ranges: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Step expression', () => {
    it('should parse a wildcard step expression', () => {
      const expr = '*/5';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        step: { type: 'numeric', value: 5 },
        type: 'step',
        value: { kind: '*', type: 'wildcard' },
      });
    });

    it('should parse a numeric step expression', () => {
      const expr = '5/10';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        step: { type: 'numeric', value: 10 },
        type: 'step',
        value: { type: 'numeric', value: 5 },
      });
    });

    it('should parse a range step expression', () => {
      const expr = '1-5/2';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        step: { type: 'numeric', value: 2 },
        type: 'step',
        value: { type: 'range' },
      });
    });

    it('should leave step validation to the validator', () => {
      const expr = '*/0';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ step: { value: 0 }, type: 'step' });
    });

    it.each([
      '/',
      '/5',
      '5/',
      '//5',
      '*/MON',
      '1-5/2/3',
      'A/5',
    ])('should not parse malformed steps: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Multi expression', () => {
    it('should parse a numeric list', () => {
      const expr = '1,3,5';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        type: 'multi',
        value: [
          { type: 'numeric', value: 1 },
          { type: 'numeric', value: 3 },
          { type: 'numeric', value: 5 },
        ],
      });
    });

    it('should parse a list of aliases', () => {
      const expr = 'MON,WED';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        type: 'multi',
        value: [
          { type: 'alias', value: 2 },
          { type: 'alias', value: 4 },
        ],
      });
    });

    it('should parse a heterogeneous list', () => {
      const expr = 'L,15,1-5';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        type: 'multi',
        value: [{ type: 'lastDay' }, { type: 'numeric' }, { type: 'range' }],
      });
    });

    it.each(['1,', ',1', '1,,2', ',', '1,2,'])('should not parse malformed lists: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Last day expression', () => {
    it('should parse the last day of month', () => {
      const expr = 'L';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ kind: 'day', raw: expr, type: 'lastDay' });
    });

    it('should parse the last weekday of month', () => {
      const expr = 'LW';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ kind: 'weekday', raw: expr, type: 'lastDay' });
    });

    it.each(['l', 'lw', 'LWX', 'LL'])('should not parse invalid last day tokens: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Nearest weekday expression', () => {
    it('should parse a nearest weekday expression', () => {
      const expr = '15W';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        type: 'nearestWeekday',
        value: { type: 'numeric', value: 15 },
      });
    });

    it('should leave day bounds to the validator', () => {
      const expr = '32W';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ type: 'nearestWeekday', value: { value: 32 } });
    });

    it.each([
      'W',
      '1WW',
      'W15',
      '15w',
      '15.5W',
    ])('should not parse invalid nearest weekday tokens: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Last day of week expression', () => {
    it('should parse a last day of week expression', () => {
      const expr = '6L';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        dow: { type: 'numeric', value: 6 },
        raw: expr,
        type: 'lastDayOfWeek',
      });
    });

    it.each([
      'L6',
      '6l',
      '6LL',
      '6L6',
    ])('should not parse invalid last day of week tokens: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Last offset expression', () => {
    it('should parse a last offset expression', () => {
      const expr = 'L-3';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        raw: expr,
        type: 'lastOffset',
        value: { type: 'numeric', value: 3 },
      });
    });

    it.each([
      'L-',
      'L-X',
      'L-3-',
      'L3',
      'l-3',
    ])('should not parse invalid last offset tokens: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Day of week (nth) expression', () => {
    it('should parse an nth day of week expression', () => {
      const expr = '5#3';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        dow: { type: 'numeric', value: 5 },
        nth: { type: 'numeric', value: 3 },
        raw: expr,
        type: 'dayOfWeek',
      });
    });

    it('should leave occurrence bounds to the validator', () => {
      const expr = '8#9';

      const result = parseExpression(expr);

      expect(result).toMatchObject({ dow: { value: 8 }, nth: { value: 9 }, type: 'dayOfWeek' });
    });

    it.each([
      '5#',
      '#3',
      '5#3#1',
      '5#A',
      'A#3',
      '5#-3',
    ])('should not parse malformed nth tokens: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Rejected input', () => {
    it.each(['', ' ', '   ', '\n', '\t'])('should not parse blank input: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });

    it.each(['@', '#', 'L-', '*/'])('should not parse lone operators: %s', expr => {
      const result = parseExpression(expr);

      expect(result).toBeUndefined();
    });
  });

  describe('Alias tables', () => {
    it('should not contain a day alias that is a prefix of another', () => {
      const names = Object.keys(DAY_ALIAS);

      for (const a of names) {
        for (const b of names) {
          if (a !== b) {
            expect(b.startsWith(a)).toBe(false);
          }
        }
      }
    });

    it('should not contain a month alias that is a prefix of another', () => {
      const names = Object.keys(MONTH_ALIAS);

      for (const a of names) {
        for (const b of names) {
          if (a !== b) {
            expect(b.startsWith(a)).toBe(false);
          }
        }
      }
    });
  });

  describe('Compound expressions', () => {
    it('should parse alias endpoints in a range (MON-FRI)', () => {
      const expr = 'MON-FRI';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        max: { type: 'alias', value: 6 },
        min: { type: 'alias', value: 2 },
        type: 'range',
      });
    });

    it('should parse alias endpoints in a step (MON-FRI/2)', () => {
      const expr = 'MON-FRI/2';

      const result = parseExpression(expr);

      expect(result).toMatchObject({
        step: { type: 'numeric', value: 2 },
        type: 'step',
        value: { max: { value: 6 }, min: { value: 2 }, type: 'range' },
      });
    });

    it.todo('should parse an alias as an nth target (MON#2)');
    it.todo('should parse an alias as the step value (*/MON)');
  });
});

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
