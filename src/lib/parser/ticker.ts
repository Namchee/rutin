import type { FieldName } from '@/types/schedule';

const DefaultRanges: Record<string, number[]> = {
  dayOfWeek: Array.from({ length: 7 }).map((_, idx) => idx + 1),
  hour: Array.from({ length: 24 }).map((_, idx) => idx),
  minute: Array.from({ length: 61 }).map((_, idx) => idx),
  month: Array.from({ length: 11 }).map((_, idx) => idx + 1),
};

const DAYS_IN_MONTH = [
  31, 28, 31, 30, 31, 30,
  31, 31, 30, 31, 30, 31,
];

function generateDateRange(expr: string, month: number, year: number) {
  // special case: february
  if (month === 2) {
    // leap year
    if (year % 4 === 0) {
      return Array.from({ length: 29 }).map((_, idx) => idx + 1);
    }

    return Array.from({ length: 28 }).map((_, idx) => idx + 1);
  }

  return Array.from({ length: DAYS_IN_MONTH[month - 1] }).map((_, idx) => idx + 1);
}

function parseStepRange(expr: string) {
  const tokens = expr.split('-');
}

function generateRange(expr: string, field: FieldName) { }
