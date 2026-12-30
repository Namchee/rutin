import type { Expression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

import {
  isAliasExpression,
  isDOWExpression,
  isLastDayExpression,
  isLastDOWExpression,
  isLastOffsetExpression,
  isMultiExpression,
  isNearestWeekdayExpression,
  isNumericExpression,
  isRangeExpression,
  isStepExpression,
  isWildcardExpression,
} from './expression';

interface TimePart {
  kind: 'second' | 'minute' | 'hour';
  text: string;
}

interface DatePart {
  kind: 'dayOfMonth' | 'dayOfWeek' | 'month' | 'year';
  text: string;
}

const MONTH_MAP = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW_MAP = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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
    case 1:
      return 'st';
    case 2:
      return 'nd';
    case 3:
      return 'rd';
    default:
      return 'th';
  }
}

function formatList(items: string[]): string {
  const visible = items.filter(Boolean);

  if (visible.length <= 1) {
    return visible.join('');
  }

  if (visible.length === 2) {
    return `${visible[0]} and ${visible[1]}`;
  }

  return `${visible.slice(0, -1).join(', ')}, and ${visible[visible.length - 1]}`;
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
      return `every ${stepper} ${unit} between ${expr.value.min.value} and ${expr.value.max.value}`;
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
    } else if (
      previous.kind === 'minute' &&
      current.kind === 'hour' &&
      previous.text === 'every minute'
    ) {
      connector = ' during ';
    }

    output += `${connector}${current.text}`;
  }

  return output;
}

function prefixDatePart(part: DatePart): string {
  const { kind, text } = part;

  if (text.startsWith('every ') || /^\d+ days? before/.test(text)) {
    return text;
  }

  switch (kind) {
    case 'dayOfMonth':
      return `on the ${text}`;

    case 'dayOfWeek':
      if (text.startsWith('last ')) {
        return `on the ${text}`;
      }

      return /^\d/.test(text) ? `on the ${text}` : `on ${text}`;

    case 'month':
    case 'year':
      return `in ${text}`;
  }
}

function connectDateParts(parts: DatePart[]): string {
  if (parts.length === 0) {
    return '';
  }

  let output = prefixDatePart(parts[0]);

  for (let index = 1; index < parts.length; index++) {
    const previous = parts[index - 1];
    const current = parts[index];

    let connector = ' in ';
    let text = current.text;

    if (current.kind === 'month') {
      if (
        (previous.kind === 'dayOfMonth' || previous.kind === 'dayOfWeek') &&
        previous.text.endsWith('of the month')
      ) {
        const suffix = 'of the month';

        output = `${output.slice(0, -suffix.length)}of ${current.text}`;

        continue;
      }

      const isRepeating = current.text.startsWith('every ');

      connector = previous.kind === 'dayOfMonth' ? ' of ' : isRepeating ? ' ' : ' in ';
    } else if (current.kind === 'year') {
      connector = current.text.startsWith('every ') ? ' ' : ' in ';
    } else if (current.kind === 'dayOfMonth' || current.kind === 'dayOfWeek') {
      connector = ' or ';
      text = prefixDatePart(current);
    }

    output += `${connector}${text}`;
  }

  return output;
}

function describeTime(expr: Partial<Record<FieldName, Expression>>): TimePart[] {
  const parts: TimePart[] = [];

  const { second, minute, hour } = expr;

  // special case: 0 * *
  if (
    isNumericExpression(second) &&
    second.value === 0 &&
    isWildcardExpression(hour) &&
    isWildcardExpression(minute)
  ) {
    parts.push({ kind: 'minute', text: 'at the start of every minute' });

    return parts;
  }

  // special case: 0 0 *
  if (
    isNumericExpression(second) &&
    second.value === 0 &&
    isWildcardExpression(hour) &&
    isNumericExpression(minute) &&
    minute.value === 0
  ) {
    parts.push({ kind: 'hour', text: 'at the start of every hour' });

    return parts;
  }

  // special case: exact clock time
  if (
    isNumericExpression(minute) &&
    isNumericExpression(hour) &&
    isNumericExpression(second) &&
    second.value === 0
  ) {
    parts.push({ kind: 'hour', text: `at ${describeClock(hour.value, minute.value)}` });
    return parts;
  }

  // special case: multiple exact clock times
  if (
    isNumericExpression(second) &&
    second.value === 0 &&
    isNumericExpression(minute) &&
    isMultiExpression(hour) &&
    hour.value.every(isNumericExpression)
  ) {
    const labels = hour.value.map(h => describeClock(h.value, minute.value));

    parts.push({ kind: 'hour', text: `at ${formatList(labels)}` });

    return parts;
  }

  if (
    isNumericExpression(second) &&
    second.value === 0 &&
    isNumericExpression(minute) &&
    minute.value === 0 &&
    !!hour
  ) {
    parts.push({ kind: 'hour', text: describeHourStart(hour) });

    return parts;
  }

  if (
    isNumericExpression(second) &&
    second.value === 0 &&
    (isNumericExpression(minute) ||
      isWildcardExpression(minute) ||
      isRangeExpression(minute) ||
      isStepExpression(minute))
  ) {
    const start = describeMinuteStart(minute);

    if (isWildcardExpression(hour)) {
      parts.push({
        kind: 'minute',
        text: isNumericExpression(minute) ? `${start} of every hour` : start,
      });

      return parts;
    }

    parts.push({ kind: 'minute', text: start });
    parts.push({ kind: 'hour', text: describeTimePart('hour', hour) });

    return parts;
  }

  const secondDescription = describeTimePart('second', second);
  const isNumericMultiSecond = isMultiExpression(second) && second.value.every(isNumericExpression);

  parts.push({
    kind: 'second',
    text: isNumericMultiSecond ? `at ${secondDescription}` : secondDescription,
  });

  const secondRepeatsEveryMinute =
    isWildcardExpression(second) ||
    (isStepExpression(second) && isWildcardExpression(second.value));

  if (!isWildcardExpression(minute) || !secondRepeatsEveryMinute) {
    parts.push({ kind: 'minute', text: describeTimePart('minute', minute) });
  }

  // An explicit hour must always be described
  if (!isWildcardExpression(hour)) {
    parts.push({ kind: 'hour', text: describeTimePart('hour', hour) });
  }

  return parts.filter(part => Boolean(part.text));
}

function describeDayOfMonth(expr: Expression): string {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => `${val.value}${ordinalSuffix(val.value)}`);

      return formatList(values);
    }

    if (expr.value.every(isNearestWeekdayExpression)) {
      const values = expr.value.map(val => `${val.value.value}${ordinalSuffix(val.value.value)}`);

      return `nearest weekday to the ${formatList(values)}`;
    }

    const parts = expr.value.map(val => describeDayOfMonth(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return 'every day';
  }

  if (isNumericExpression(expr)) {
    return `${expr.value}${ordinalSuffix(expr.value)}`;
  }

  if (isRangeExpression(expr)) {
    return `${expr.min.value}${ordinalSuffix(expr.min.value)} through ${expr.max.value}${ordinalSuffix(expr.max.value)}`;
  }

  if (isNearestWeekdayExpression(expr)) {
    return `nearest weekday to the ${expr.value.value}${ordinalSuffix(expr.value.value)}`;
  }

  if (isLastDayExpression(expr)) {
    return expr.kind === 'weekday' ? 'last weekday of the month' : 'last day of the month';
  }

  if (isLastOffsetExpression(expr)) {
    return `${expr.value.value} day${expr.value.value !== 1 ? 's' : ''} before the last day of the month`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} day`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} day between ${expr.value.min.value}${ordinalSuffix(expr.value.min.value)} and ${expr.value.max.value}${ordinalSuffix(expr.value.max.value)}`;
    }

    return `every ${stepper} day starting from the ${expr.value.value}${ordinalSuffix(expr.value.value)}`;
  }

  // shouldn't hit here
  return '';
}

function describeMonth(expr: Expression): string {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => MONTH_MAP[val.value - 1]);

      return formatList(values);
    }

    const parts = expr.value.map(val => describeMonth(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return 'every month';
  }

  if (isNumericExpression(expr) || isAliasExpression(expr)) {
    return MONTH_MAP[expr.value - 1];
  }

  if (isRangeExpression(expr)) {
    return `${MONTH_MAP[expr.min.value - 1]} through ${MONTH_MAP[expr.max.value - 1]}`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} month`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} month between ${MONTH_MAP[expr.value.min.value - 1]} and ${MONTH_MAP[expr.value.max.value - 1]}`;
    }

    return `every ${stepper} month starting from ${MONTH_MAP[expr.value.value - 1]}`;
  }

  // shouldn't hit here
  return '';
}

// assume that 1 = Sunday, 7 = Saturday
function describeDayOfWeek(expr: Expression): string {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => DOW_MAP[val.value - 1]);

      return formatList(values);
    }

    const parts = expr.value.map(val => describeDayOfWeek(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return 'every day';
  }

  if (isNumericExpression(expr) || isAliasExpression(expr)) {
    return DOW_MAP[expr.value - 1];
  }

  if (isLastDOWExpression(expr)) {
    return `last ${DOW_MAP[expr.dow.value - 1]} of the month`;
  }

  if (isLastDayExpression(expr)) {
    return 'Saturday';
  }

  if (isDOWExpression(expr)) {
    return `${expr.nth.value}${ordinalSuffix(expr.nth.value)} ${DOW_MAP[expr.dow.value - 1]}`;
  }

  if (isRangeExpression(expr)) {
    return `${DOW_MAP[expr.min.value - 1]} through ${DOW_MAP[expr.max.value - 1]}`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} day of the week`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} day of the week between ${DOW_MAP[expr.value.min.value - 1]} and ${DOW_MAP[expr.value.max.value - 1]}`;
    }

    return `every ${stepper} day of the week starting from ${DOW_MAP[expr.value.value - 1]}`;
  }

  // shouldn't hit here
  return '';
}

function describeYear(expr: Expression): string {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => String(val.value));

      return formatList(values);
    }

    const parts = expr.value.map(val => describeYear(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return 'every year';
  }

  if (isNumericExpression(expr)) {
    return String(expr.value);
  }

  if (isRangeExpression(expr)) {
    return `${expr.min.value} through ${expr.max.value}`;
  }

  if (isStepExpression(expr)) {
    const stepper = `${expr.step.value}${ordinalSuffix(expr.step.value)}`;

    if (isWildcardExpression(expr.value)) {
      return `every ${stepper} year`;
    }

    if (isRangeExpression(expr.value)) {
      return `every ${stepper} year between ${expr.value.min.value} and ${expr.value.max.value}`;
    }

    return `every ${stepper} year starting from ${expr.value.value}`;
  }

  // shouldn't hit here
  return '';
}

function describeDate(expr: Partial<Record<FieldName, Expression>>): DatePart[] {
  const parts: DatePart[] = [];

  const { dayOfMonth, dayOfWeek, month, year } = expr;
  let dayOfMonthText = dayOfMonth ? describeDayOfMonth(dayOfMonth) : '';
  let dayOfWeekText = dayOfWeek ? describeDayOfWeek(dayOfWeek) : '';

  // If one day field is an unrestricted wildcard, the constrained one wins.
  if (dayOfMonthText && dayOfWeekText) {
    if (dayOfMonthText === 'every day') {
      dayOfMonthText = '';
    } else if (dayOfWeekText === 'every day') {
      dayOfWeekText = '';
    }
  }

  if (dayOfMonthText) {
    parts.push({ kind: 'dayOfMonth', text: dayOfMonthText });
  }

  if (dayOfWeekText) {
    parts.push({ kind: 'dayOfWeek', text: dayOfWeekText });
  }

  const isEveryDay = dayOfMonthText === 'every day' || dayOfWeekText === 'every day';

  if (month) {
    const text = describeMonth(month);

    if (text && !(isEveryDay && text === 'every month')) {
      parts.push({ kind: 'month', text });
    }
  }

  if (year) {
    const text = describeYear(year);

    if (text && !(isEveryDay && text === 'every year')) {
      parts.push({ kind: 'year', text });
    }
  }

  return parts;
}

export function describe(expr: Partial<Record<FieldName, Expression>>) {
  const time = connectTimeParts(describeTime(expr));

  const isContinuous = /^(every |at the start of (every|each) )/i.test(time);
  const dateParts = describeDate(expr);
  const date = connectDateParts(isContinuous ? dateParts.filter(part => part.text !== 'every day') : dateParts);

  const output = [time, date].filter(Boolean).join(' ');

  // capitalize
  return output.slice(0, 1).toUpperCase() + output.slice(1);
}
