import type { Expression, NumericExpression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

import { isMultiExpression, isNumericExpression, isRangeExpression, isStepExpression, isWildcardExpression } from './expression';

function describeClock(hour: NumericExpression, minute: NumericExpression) {
  if (hour.value === 0 && minute.value === 0) {
    return 'at midnight';
  }

  if (hour.value === 12 && minute.value === 0) {
    return 'at noon';
  }

  return `at ${String(hour.value).padStart(2, '0')}:${String(minute.value).padStart(2, '0')}`;
}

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

function describeTimePart(unit: string, expr?: Expression): string {
  if (isMultiExpression(expr)) {
    const descriptors = expr.value.map(val => describeTimePart(unit, val));

    return descriptors.join(', ');
  }

  if (isWildcardExpression(expr)) {
    return `every ${unit}`;
  }

  if (isNumericExpression(expr)) {
    return `${unit} ${expr.value}`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} ${unit}`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} ${unit} between ${expr.value.min} to ${expr.value.max}`;
    }

    return `every ${stepper} ${unit} starting from ${expr.value.value}`;
  }

  if (isRangeExpression(expr)) {
    return `${unit}s ${expr.min.value} through ${expr.max.value}`;
  }

  // shouldn't hit here?
  return '';
}

function describeMinuteStart(minute: Expression): string {
  if (isRangeExpression(minute)) {
    return `at the start of each minute from ${minute.min.value} through ${minute.max.value}`;
  }

  return `at the start of ${describeTimePart('minute', minute)}`;
}

function describeHourStart(hour: Expression): string {
  if (isRangeExpression(hour)) {
    return `at the start of each hour from ${hour.min.value} through ${hour.max.value}`;
  }

  return `at the start of ${describeTimePart('hour', hour)}`;
}

function describeTime(second?: Expression, minute?: Expression, hour?: Expression): string[] {
  const descriptions: string[] = [];

  // special case: 0 * *
  if (isNumericExpression(second) && second.value === 0 && isWildcardExpression(hour) && isWildcardExpression(minute)) {
    descriptions.push('at the start of every minute');

    return descriptions;
  }

  // special case: 0 0 *
  if (isNumericExpression(second) && second.value === 0 && isWildcardExpression(hour) && isNumericExpression(minute) && minute.value === 0) {
    descriptions.push('at the start of every hour');

    return descriptions;
  }

  // special case: exact clock time
  if (isNumericExpression(minute) && isNumericExpression(hour) && isNumericExpression(second) && second.value === 0) {
    descriptions.push(describeClock(hour, minute));
    return descriptions;
  }

  if (isNumericExpression(second) && second.value === 0 && isNumericExpression(minute) && minute.value === 0 && !!hour) {
    descriptions.push(describeHourStart(hour));

    return descriptions;
  }

  if (isNumericExpression(second) && second.value === 0 && (isNumericExpression(minute) || isWildcardExpression(minute) || isRangeExpression(minute) || isStepExpression(minute))) {
    const start = describeMinuteStart(minute);

    if (isWildcardExpression(hour)) {
      descriptions.push(isNumericExpression(minute) ? `${start} of every hour` : start);

      return descriptions;
    }

    descriptions.push(start);
    descriptions.push(describeTimePart('hour', hour));

    return descriptions;
  }

  descriptions.push(describeTimePart('second', second));

  const secondRepeatsEveryMinute = isWildcardExpression(second) || (isStepExpression(second) && isWildcardExpression(second.value));

  if (!isWildcardExpression(minute) || !secondRepeatsEveryMinute) {
    descriptions.push(describeTimePart('minute', minute));
  }

  // An explicit hour must always be described
  if (!isWildcardExpression(hour)) {
    descriptions.push(describeTimePart('hour', hour));
  }

  return descriptions.filter(Boolean);
}

export function describe(expr: Partial<Record<FieldName, Expression>>) {
  const time = describeTime(expr.second, expr.minute, expr.hour);

  const output = time.join(' at ');

  // capitalize
  return output.slice(0, 1).toUpperCase() + output.slice(1);
}
