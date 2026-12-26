import type { Expression, NumericExpression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

import { isMultiExpression, isNumericExpression, isRangeExpression, isStepExpression, isWildcardExpression } from './expression';

function ordinalSuffix(value: number) {
  const remainder = value % 100;

  if (remainder >= 11 && remainder <= 13) {
    return 'th';
  }

  switch (value % 10) {
    case 1: return 'st';
    case 2: return 'nd';
    case 3: return 'rd';
    default: return 'th';
  }
}

function describeClock(hour: NumericExpression, minute: NumericExpression) {
  if (hour.value === 0 && minute.value === 0) {
    return 'at midnight';
  }

  if (hour.value === 12 && minute.value === 0) {
    return 'at noon';
  }

  return `at ${String(hour.value).padStart(2, '0')}:${String(minute.value).padStart(2, '0')}`;
}

function describeMinute(expr: Expression): string {
  if (isMultiExpression(expr)) {
    const descriptors = expr.value.map(val => describeMinute(val));

    return descriptors.join(', ');
  }

  if (isNumericExpression(expr)) {
    return `at minute ${expr.value}`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} minute`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} minute between ${expr.value.min} to ${expr.value.max}`;
    }

    return `every ${stepper} minute starting from ${expr.value.value}`;
  }

  if (isRangeExpression(expr)) {
    return `at minute ${expr.min.value} through ${expr.max.value}`;
  }

  // shouldn't hit here?
  return '';
}

function describeHour(expr: Expression) {
  if (isMultiExpression(expr)) {
    const descriptors = expr.value.map(val => describeMinute(val));

    return descriptors.join(', ');
  }

  if (isNumericExpression(expr)) {
    return `at hour ${expr.value}`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} hour`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} hour between ${expr.value.min} to ${expr.value.max}`;
    }

    return `every ${stepper} hour starting from ${expr.value.value}`;
  }

  if (isRangeExpression(expr)) {
    return `at hour ${expr.min.value} through ${expr.max.value}`;
  }

  // shouldn't hit here?
  return '';
}

function describeTime(second: Expression, minute: Expression, hour: Expression): string[] {
  const descriptions: string[] = [];

  if (isNumericExpression(second) && second.value === 0 && isWildcardExpression(hour) && isWildcardExpression(minute)) {
    descriptions.push('at the start of every minute');

    return descriptions;
  }

  if (isNumericExpression(second) && second.value === 0 && isWildcardExpression(hour) && isNumericExpression(minute) && minute.value === 0) {
    descriptions.push('at the start of every hour');

    return descriptions;
  }


  if (isWildcardExpression(second)) {
    descriptions.push('every second');

    // special case
    if (isNumericExpression(minute) && isNumericExpression(hour)) {
      descriptions.push(describeClock(hour, minute));
      return descriptions;
    }

    if (!isWildcardExpression(minute)) {
      descriptions.push(describeMinute(minute));
    }

    if (!isWildcardExpression(hour)) {
      descriptions.push(describeHour(hour));
    }

    return descriptions;
  }


  return descriptions;
}

export function describe(expr: Partial<Record<FieldName, Expression>>) { }
