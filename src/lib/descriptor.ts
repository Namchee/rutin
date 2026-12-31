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

export interface DescriptorSegment {
  text: string;
  highlight?: boolean;
}

type RichText = DescriptorSegment[];

interface TimePart {
  kind: 'second' | 'minute' | 'hour';
  text: RichText;
}

interface DatePart {
  kind: 'dayOfMonth' | 'dayOfWeek' | 'month' | 'year';
  text: RichText;
}

const MONTH_MAP = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW_MAP = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function plain(text: string): RichText {
  return text ? [{ text }] : [];
}

function highlight(text: string): RichText {
  return text ? [{ highlight: true, text }] : [];
}

function concat(...parts: RichText[]): RichText {
  return parts.flat();
}

function textOf(parts: RichText): string {
  return parts.map(part => part.text).join('');
}

function formatList(items: RichText[]): RichText {
  const visible = items.filter(item => textOf(item).length > 0);

  if (visible.length === 0) {
    return [];
  }

  if (visible.length === 1) {
    return visible[0];
  }

  if (visible.length === 2) {
    return concat(visible[0], plain(' and '), visible[1]);
  }

  const result: RichText = [];

  for (let index = 0; index < visible.length - 1; index++) {
    if (index > 0) {
      result.push(...plain(', '));
    }

    result.push(...visible[index]);
  }

  result.push(...plain(', and '), ...visible[visible.length - 1]);

  return result;
}

function trimSuffix(parts: RichText, suffix: string): RichText {
  const result = parts.map(part => ({ ...part }));
  let remaining = suffix.length;

  while (remaining > 0 && result.length > 0) {
    const last = result[result.length - 1];
    const amount = Math.min(remaining, last.text.length);

    last.text = last.text.slice(0, last.text.length - amount);
    remaining -= amount;

    if (!last.text) {
      result.pop();
    }
  }

  return result;
}

function capitalize(parts: RichText): RichText {
  const result = parts.map(part => ({ ...part }));
  const first = result.find(part => part.text.length > 0);

  if (first) {
    first.text = first.text.slice(0, 1).toUpperCase() + first.text.slice(1);
  }

  return result;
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

function ordinal(value: number): string {
  return `${value}${ordinalSuffix(value)}`;
}

function describeTimePart(unit: string, expr?: Expression): RichText {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => highlight(String(val.value)));

      return concat(plain(`${unit} `), formatList(values));
    }

    const descriptors = expr.value.map(val => describeTimePart(unit, val));

    return formatList(descriptors);
  }

  if (isWildcardExpression(expr)) {
    return plain(`every ${unit}`);
  }

  if (isNumericExpression(expr)) {
    return concat(plain(`${unit} `), highlight(String(expr.value)));
  }

  if (isStepExpression(expr)) {
    const stepper = highlight(ordinal(expr.step.value));

    if (isWildcardExpression(expr.value)) {
      return concat(plain('every '), stepper, plain(` ${unit}`));
    }

    if (isRangeExpression(expr.value)) {
      return concat(
        plain('every '),
        stepper,
        plain(` ${unit} between `),
        highlight(String(expr.value.min.value)),
        plain(' and '),
        highlight(String(expr.value.max.value)),
      );
    }

    return concat(
      plain('every '),
      stepper,
      plain(` ${unit} starting from `),
      highlight(String(expr.value.value)),
    );
  }

  if (isRangeExpression(expr)) {
    return concat(
      plain(`${unit}s `),
      highlight(String(expr.min.value)),
      plain(' through '),
      highlight(String(expr.max.value)),
    );
  }

  // shouldn't hit here?
  return [];
}

function describeMinuteStart(minute: Expression): RichText {
  if (isRangeExpression(minute)) {
    return concat(
      plain('at the start of each minute from '),
      highlight(String(minute.min.value)),
      plain(' through '),
      highlight(String(minute.max.value)),
    );
  }

  return concat(plain('at the start of '), describeTimePart('minute', minute));
}

function describeHourStart(hour: Expression): RichText {
  if (isRangeExpression(hour)) {
    return concat(
      plain('at the start of each hour from '),
      highlight(String(hour.min.value)),
      plain(' through '),
      highlight(String(hour.max.value)),
    );
  }

  return concat(plain('at the start of '), describeTimePart('hour', hour));
}

function connectTimeParts(parts: TimePart[]): RichText {
  if (parts.length === 0) {
    return [];
  }

  let output: RichText = [...parts[0].text];

  for (let index = 1; index < parts.length; index++) {
    const previous = parts[index - 1];
    const current = parts[index];
    const previousText = textOf(previous.text);

    let connector = ' of ';

    if (previous.kind === 'second' && previousText.startsWith('every ')) {
      connector = ' during ';
    } else if (
      previous.kind === 'minute' &&
      current.kind === 'hour' &&
      previousText === 'every minute'
    ) {
      connector = ' during ';
    }

    output = concat(output, plain(connector), current.text);
  }

  return output;
}

function prefixDatePart(part: DatePart): RichText {
  const text = textOf(part.text);

  if (!text) {
    return [];
  }

  if (text.startsWith('every ') || /^\d+ days? before/.test(text)) {
    return part.text;
  }

  switch (part.kind) {
    case 'dayOfMonth':
      return concat(plain('on the '), part.text);

    case 'dayOfWeek':
      if (text.startsWith('last ')) {
        return concat(plain('on the '), part.text);
      }

      return concat(plain(/^\d/.test(text) ? 'on the ' : 'on '), part.text);

    case 'month':
    case 'year':
      return concat(plain('in '), part.text);
  }
}

function connectDateParts(parts: DatePart[]): RichText {
  if (parts.length === 0) {
    return [];
  }

  let output = prefixDatePart(parts[0]);

  for (let index = 1; index < parts.length; index++) {
    const previous = parts[index - 1];
    const current = parts[index];
    const previousText = textOf(previous.text);
    const currentText = textOf(current.text);

    let connector = ' in ';
    let text = current.text;

    if (current.kind === 'month') {
      if (
        (previous.kind === 'dayOfMonth' || previous.kind === 'dayOfWeek') &&
        previousText.endsWith('of the month')
      ) {
        const suffix = 'of the month';

        output = concat(trimSuffix(output, suffix), plain('of '), current.text);

        continue;
      }

      const isRepeating = currentText.startsWith('every ');

      connector = previous.kind === 'dayOfMonth' ? ' of ' : isRepeating ? ' ' : ' in ';
    } else if (current.kind === 'year') {
      connector = currentText.startsWith('every ') ? ' ' : ' in ';
    } else if (current.kind === 'dayOfMonth' || current.kind === 'dayOfWeek') {
      connector = ' or ';
      text = prefixDatePart(current);
    }

    output = concat(output, plain(connector), text);
  }

  return output;
}

function describeTime(expr: Partial<Record<FieldName, Expression>>): TimePart[] {
  const parts: TimePart[] = [];

  const { second, minute, hour } = expr;
  const isZeroSecond = second === undefined || (isNumericExpression(second) && second.value === 0);

  // special case: 0 * *
  if (
    isNumericExpression(second) &&
    second.value === 0 &&
    isWildcardExpression(hour) &&
    isWildcardExpression(minute)
  ) {
    parts.push({ kind: 'minute', text: plain('at the start of every minute') });

    return parts;
  }

  // special case: 0 0 *
  if (
    isZeroSecond &&
    isWildcardExpression(hour) &&
    isNumericExpression(minute) &&
    minute.value === 0
  ) {
    parts.push({ kind: 'hour', text: plain('at the start of every hour') });

    return parts;
  }

  // special case: exact clock time
  if (isNumericExpression(minute) && isNumericExpression(hour) && isZeroSecond) {
    parts.push({
      kind: 'hour',
      text: concat(plain('at '), highlight(describeClock(hour.value, minute.value))),
    });

    return parts;
  }

  // special case: multiple exact clock times
  if (
    isZeroSecond &&
    isNumericExpression(minute) &&
    isMultiExpression(hour) &&
    hour.value.every(isNumericExpression)
  ) {
    const labels = hour.value.map(h => highlight(describeClock(h.value, minute.value)));

    parts.push({ kind: 'hour', text: concat(plain('at '), formatList(labels)) });

    return parts;
  }

  if (
    isZeroSecond &&
    isNumericExpression(minute) &&
    minute.value === 0 &&
    !!hour
  ) {
    parts.push({ kind: 'hour', text: describeHourStart(hour) });

    return parts;
  }

  const hasExplicitZeroSecond = isNumericExpression(second) && second.value === 0;

  if (
    isZeroSecond &&
    (isNumericExpression(minute) ||
      isRangeExpression(minute) ||
      isStepExpression(minute) ||
      (hasExplicitZeroSecond && isWildcardExpression(minute)))
  ) {
    const start = describeMinuteStart(minute);

    if (isWildcardExpression(hour)) {
      parts.push({
        kind: 'minute',
        text: isNumericExpression(minute) ? concat(start, plain(' of every hour')) : start,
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
    text: isNumericMultiSecond ? concat(plain('at '), secondDescription) : secondDescription,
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

  return parts.filter(part => textOf(part.text).length > 0);
}

function describeDayOfMonth(expr: Expression): RichText {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => highlight(ordinal(val.value)));

      return formatList(values);
    }

    if (expr.value.every(isNearestWeekdayExpression)) {
      const values = expr.value.map(val => highlight(ordinal(val.value.value)));

      return concat(plain('nearest weekday to the '), formatList(values));
    }

    const parts = expr.value.map(val => describeDayOfMonth(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return plain('every day');
  }

  if (isNumericExpression(expr)) {
    return highlight(ordinal(expr.value));
  }

  if (isRangeExpression(expr)) {
    return concat(
      highlight(ordinal(expr.min.value)),
      plain(' through '),
      highlight(ordinal(expr.max.value)),
    );
  }

  if (isNearestWeekdayExpression(expr)) {
    return concat(plain('nearest weekday to the '), highlight(ordinal(expr.value.value)));
  }

  if (isLastDayExpression(expr)) {
    return concat(
      highlight(expr.kind === 'weekday' ? 'last weekday' : 'last day'),
      plain(' of the month'),
    );
  }

  if (isLastOffsetExpression(expr)) {
    const offset = expr.value.value;

    return concat(
      highlight(`${offset} day${offset !== 1 ? 's' : ''}`),
      plain(' before the '),
      highlight('last day'),
      plain(' of the month'),
    );
  }

  if (isStepExpression(expr)) {
    const stepper = highlight(ordinal(expr.step.value));

    if (isWildcardExpression(expr.value)) {
      return concat(plain('every '), stepper, plain(' day'));
    }

    if (isRangeExpression(expr.value)) {
      return concat(
        plain('every '),
        stepper,
        plain(' day between '),
        highlight(ordinal(expr.value.min.value)),
        plain(' and '),
        highlight(ordinal(expr.value.max.value)),
      );
    }

    return concat(
      plain('every '),
      stepper,
      plain(' day starting from the '),
      highlight(ordinal(expr.value.value)),
    );
  }

  // shouldn't hit here
  return [];
}

function describeMonth(expr: Expression): RichText {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => highlight(MONTH_MAP[val.value - 1]));

      return formatList(values);
    }

    const parts = expr.value.map(val => describeMonth(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return plain('every month');
  }

  if (isNumericExpression(expr) || isAliasExpression(expr)) {
    return highlight(MONTH_MAP[expr.value - 1]);
  }

  if (isRangeExpression(expr)) {
    return concat(
      highlight(MONTH_MAP[expr.min.value - 1]),
      plain(' through '),
      highlight(MONTH_MAP[expr.max.value - 1]),
    );
  }

  if (isStepExpression(expr)) {
    const stepper = highlight(ordinal(expr.step.value));

    if (isWildcardExpression(expr.value)) {
      return concat(plain('every '), stepper, plain(' month'));
    }

    if (isRangeExpression(expr.value)) {
      return concat(
        plain('every '),
        stepper,
        plain(' month between '),
        highlight(MONTH_MAP[expr.value.min.value - 1]),
        plain(' and '),
        highlight(MONTH_MAP[expr.value.max.value - 1]),
      );
    }

    return concat(
      plain('every '),
      stepper,
      plain(' month starting from '),
      highlight(MONTH_MAP[expr.value.value - 1]),
    );
  }

  // shouldn't hit here
  return [];
}

// assume that 1 = Sunday, 7 = Saturday
function describeDayOfWeek(expr: Expression): RichText {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => highlight(DOW_MAP[val.value - 1]));

      return formatList(values);
    }

    const parts = expr.value.map(val => describeDayOfWeek(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return plain('every day');
  }

  if (isNumericExpression(expr) || isAliasExpression(expr)) {
    return highlight(DOW_MAP[expr.value - 1]);
  }

  if (isLastDOWExpression(expr)) {
    return concat(plain('last '), highlight(DOW_MAP[expr.dow.value - 1]), plain(' of the month'));
  }

  if (isLastDayExpression(expr)) {
    return highlight('Saturday');
  }

  if (isDOWExpression(expr)) {
    return concat(
      highlight(ordinal(expr.nth.value)),
      plain(' '),
      highlight(DOW_MAP[expr.dow.value - 1]),
    );
  }

  if (isRangeExpression(expr)) {
    return concat(
      highlight(DOW_MAP[expr.min.value - 1]),
      plain(' through '),
      highlight(DOW_MAP[expr.max.value - 1]),
    );
  }

  if (isStepExpression(expr)) {
    const stepper = highlight(ordinal(expr.step.value));

    if (isWildcardExpression(expr.value)) {
      return concat(plain('every '), stepper, plain(' day of the week'));
    }

    if (isRangeExpression(expr.value)) {
      return concat(
        plain('every '),
        stepper,
        plain(' day of the week between '),
        highlight(DOW_MAP[expr.value.min.value - 1]),
        plain(' and '),
        highlight(DOW_MAP[expr.value.max.value - 1]),
      );
    }

    return concat(
      plain('every '),
      stepper,
      plain(' day of the week starting from '),
      highlight(DOW_MAP[expr.value.value - 1]),
    );
  }

  // shouldn't hit here
  return [];
}

function describeYear(expr: Expression): RichText {
  if (isMultiExpression(expr)) {
    if (expr.value.every(isNumericExpression)) {
      const values = expr.value.map(val => highlight(String(val.value)));

      return formatList(values);
    }

    const parts = expr.value.map(val => describeYear(val));

    return formatList(parts);
  }

  if (isWildcardExpression(expr) && expr.kind === '*') {
    return plain('every year');
  }

  if (isNumericExpression(expr)) {
    return highlight(String(expr.value));
  }

  if (isRangeExpression(expr)) {
    return concat(
      highlight(String(expr.min.value)),
      plain(' through '),
      highlight(String(expr.max.value)),
    );
  }

  if (isStepExpression(expr)) {
    const stepper = highlight(ordinal(expr.step.value));

    if (isWildcardExpression(expr.value)) {
      return concat(plain('every '), stepper, plain(' year'));
    }

    if (isRangeExpression(expr.value)) {
      return concat(
        plain('every '),
        stepper,
        plain(' year between '),
        highlight(String(expr.value.min.value)),
        plain(' and '),
        highlight(String(expr.value.max.value)),
      );
    }

    return concat(
      plain('every '),
      stepper,
      plain(' year starting from '),
      highlight(String(expr.value.value)),
    );
  }

  // shouldn't hit here
  return [];
}

function describeDate(expr: Partial<Record<FieldName, Expression>>): DatePart[] {
  const parts: DatePart[] = [];

  const { dayOfMonth, dayOfWeek, month, year } = expr;
  let dayOfMonthText: RichText = dayOfMonth ? describeDayOfMonth(dayOfMonth) : [];
  let dayOfWeekText: RichText = dayOfWeek ? describeDayOfWeek(dayOfWeek) : [];

  // If one day field is an unrestricted wildcard, the constrained one wins.
  if (textOf(dayOfMonthText) && textOf(dayOfWeekText)) {
    if (textOf(dayOfMonthText) === 'every day') {
      dayOfMonthText = [];
    } else if (textOf(dayOfWeekText) === 'every day') {
      dayOfWeekText = [];
    }
  }

  if (textOf(dayOfMonthText)) {
    parts.push({ kind: 'dayOfMonth', text: dayOfMonthText });
  }

  if (textOf(dayOfWeekText)) {
    parts.push({ kind: 'dayOfWeek', text: dayOfWeekText });
  }

  const isEveryDay = textOf(dayOfMonthText) === 'every day' || textOf(dayOfWeekText) === 'every day';

  if (month) {
    const text = describeMonth(month);

    if (textOf(text) && !(isEveryDay && textOf(text) === 'every month')) {
      parts.push({ kind: 'month', text });
    }
  }

  if (year) {
    const text = describeYear(year);

    if (textOf(text) && !(isEveryDay && textOf(text) === 'every year')) {
      parts.push({ kind: 'year', text });
    }
  }

  return parts;
}

export function describeSegments(expr: Partial<Record<FieldName, Expression>>): DescriptorSegment[] {
  const time = connectTimeParts(describeTime(expr));
  const timeText = textOf(time);

  const isContinuous =
    /^every /i.test(timeText) ||
    (timeText.toLowerCase().startsWith('at the start of ') && /\b(every|each)\b/i.test(timeText));
  const dateParts = describeDate(expr);
  const visibleDateParts = isContinuous
    ? dateParts.filter(part => textOf(part.text) !== 'every day')
    : dateParts;
  const date = connectDateParts(visibleDateParts);
  const dateText = textOf(date);

  let output: RichText = time;

  if (dateText) {
    output = timeText ? concat(output, plain(' '), date) : date;
  }

  return capitalize(output);
}

export function describe(expr: Partial<Record<FieldName, Expression>>) {
  return textOf(describeSegments(expr));
}
