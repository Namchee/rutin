import type { ScheduleFormat, TokenMap } from '@/types/schedule';

import {
  DAY_OF_MONTH_NODES,
  DAY_OF_WEEK_NODES,
  LAST_DAY_ONLY,
  STAR_OR_QUESTION,
} from '../v2/validator';
import { createScheduleParser, MonthToNumber, OneBasedDayToNumber, UnixLikeMacros } from './base';
import { decomposeSystemdTokens } from './systemd';
import { toOneBasedDayOfWeek } from './weekday-lib';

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

export const QuartzParser = createScheduleParser({
  convert(tokens: TokenMap, raw: string, from: ScheduleFormat) {
    if (from === 'quartz') {
      return {
        tokens,
        value: raw,
      };
    }

    const isUnixLike = ['unix', 'node'].includes(from);

    if (isUnixLike && raw.trim() in UnixLikeMacros) {
      const actual = UnixLikeMacros[raw.trim()];
      return this.convert(tokenizer(actual), actual, 'unix');
    }

    let seconds = tokens.second?.value;
    let minute = tokens.minute?.value;
    let hour = tokens.hour?.value;
    let dayOfMonth = tokens.dayOfMonth?.value;
    let month = tokens.month?.value;
    let dayOfWeek = tokens.dayOfWeek?.value;
    let year = tokens.year?.value;

    if (from === 'systemd') {
      const systemd = decomposeSystemdTokens(tokens);
      seconds = systemd.second;
      minute = systemd.minute;
      hour = systemd.hour;
      dayOfMonth = systemd.dayOfMonth;
      month = systemd.month;
      dayOfWeek = systemd.dayOfWeek;
      year = systemd.year;
    }

    const normalizedDayOfMonth = dayOfMonth ?? '*';

    let normalizedDayOfWeek = '*';
    if (dayOfWeek) {
      normalizedDayOfWeek = dayOfWeek;

      if (isUnixLike) {
        normalizedDayOfWeek = toOneBasedDayOfWeek(normalizedDayOfWeek);
      }
    }

    const yearPart = year ? ` ${year}` : '';

    const serialized = `${seconds ?? '0'} ${minute} ${hour} ${normalizedDayOfMonth} ${month} ${normalizedDayOfWeek}${yearPart}`;

    return {
      tokens: tokenizer(serialized),
      value: serialized,
    };
  },
  fieldOrder: ['second', 'minute', 'hour', 'dayOfMonth', 'month', 'dayOfWeek', 'year'],
  fields: {
    dayOfMonth: { allow: DAY_OF_MONTH_NODES, max: 31, min: 1, wildcardKinds: STAR_OR_QUESTION },
    // 7 is Sunday
    dayOfWeek: {
      aliases: OneBasedDayToNumber,
      allow: DAY_OF_WEEK_NODES,
      lastDayKinds: LAST_DAY_ONLY,
      max: 7,
      min: 0,
      wildcardKinds: STAR_OR_QUESTION,
    },
    hour: { max: 23, min: 0 },
    minute: { max: 59, min: 0 },
    month: { aliases: MonthToNumber, max: 12, min: 1 },
    second: { max: 59, min: 0 },
    year: { max: 2199, min: 1970, optional: true },
  },
  isDoWZeroBased: false,
  tokenizer,
});
