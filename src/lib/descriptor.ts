import type { Expression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

import { isMultiExpression, isNumericExpression, isRangeExpression, isStepExpression, isWildcardExpression } from './expression';

interface TimePart {
  kind: 'second' | 'minute' | 'hour';
  text: string;
}

function describeClock(hour: number, minute: number): string {
  if (hour === 0 && minute === 0) {
    return 'midnight';
  }

  if (hour === 12 && minute === 0) {
    return 'noon';
  }

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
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

function formatList(items: string[]): string {
  if (items.length <= 1) {
    return items.join('');
  }

  if (items.length === 2) {
    return `${items[0]} and ${items[1]}`;
  }

  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function describeTimePart(unit: string, expr?: Expression): string {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => String(val.value));

      return `${unit} ${formatList(values)}`;
    }

    const descriptors = expr.value.map(val => describeTimePart(unit, val));

    return formatList(descriptors);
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

function connectTimeParts(parts: TimePart[]): string {
  if (parts.length === 0) {
    return '';
  }

  let output = parts[0].text;

  for (let index = 1; index < parts.length; index++) {
    const previous = parts[index - 1];
    const current = parts[index];

    let connector = ' of ';

    if (previous.kind === 'second' && previous.text.startsWith('every ')) {
      connector = ' during ';
    } else if (previous.kind === 'minute' && current.kind === 'hour' && previous.text === 'every minute') {
      connector = ' during ';
    }

    output += `${connector}${current.text}`;
  }

  return output;
}

function describeTime(second?: Expression, minute?: Expression, hour?: Expression): TimePart[] {
  const descriptions: TimePart[] = [];

  // special case: 0 * *
  if (isNumericExpression(second) && second.value === 0 && isWildcardExpression(hour) && isWildcardExpression(minute)) {
    descriptions.push({ kind: 'minute', text: 'at the start of every minute' });

    return descriptions;
  }

  // special case: 0 0 *
  if (isNumericExpression(second) && second.value === 0 && isWildcardExpression(hour) && isNumericExpression(minute) && minute.value === 0) {
    descriptions.push({ kind: 'hour', text: 'at the start of every hour' });

    return descriptions;
  }

  // special case: exact clock time
  if (isNumericExpression(minute) && isNumericExpression(hour) && isNumericExpression(second) && second.value === 0) {
    descriptions.push({ kind: 'hour', text: `at ${describeClock(hour.value, minute.value)}` });
    return descriptions;
  }

  // special case: multiple exact clock times
  if (isNumericExpression(second) && second.value === 0 && isNumericExpression(minute) && isMultiExpression(hour) && hour.value.every(isNumericExpression)) {
    const labels = hour.value.map(h => describeClock(h.value, minute.value));

    descriptions.push({ kind: 'hour', text: `at ${formatList(labels)}` });

    return descriptions;
  }

  if (isNumericExpression(second) && second.value === 0 && isNumericExpression(minute) && minute.value === 0 && !!hour) {
    descriptions.push({ kind: 'hour', text: describeHourStart(hour) });

    return descriptions;
  }

  if (isNumericExpression(second) && second.value === 0 && (isNumericExpression(minute) || isWildcardExpression(minute) || isRangeExpression(minute) || isStepExpression(minute))) {
    const start = describeMinuteStart(minute);

    if (isWildcardExpression(hour)) {
      descriptions.push({ kind: 'minute', text: isNumericExpression(minute) ? `${start} of every hour` : start });

      return descriptions;
    }

    descriptions.push({ kind: 'minute', text: start });
    descriptions.push({ kind: 'hour', text: describeTimePart('hour', hour) });

    return descriptions;
  }

  const secondDescription = describeTimePart('second', second);
  const isNumericMultiSecond = isMultiExpression(second) && second.value.every(isNumericExpression);

  descriptions.push({ kind: 'second', text: isNumericMultiSecond ? `at ${secondDescription}` : secondDescription });

  const secondRepeatsEveryMinute = isWildcardExpression(second) || (isStepExpression(second) && isWildcardExpression(second.value));

  if (!isWildcardExpression(minute) || !secondRepeatsEveryMinute) {
    descriptions.push({ kind: 'minute', text: describeTimePart('minute', minute) });
  }

  // An explicit hour must always be described
  if (!isWildcardExpression(hour)) {
    descriptions.push({ kind: 'hour', text: describeTimePart('hour', hour) });
  }

  return descriptions.filter(part => Boolean(part.text));
}

export function describe(expr: Partial<Record<FieldName, Expression>>) {
  const time = describeTime(expr.second, expr.minute, expr.hour);

  const output = connectTimeParts(time);

  // capitalize
  return output.slice(0, 1).toUpperCase() + output.slice(1);
}
