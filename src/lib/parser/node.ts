import type { ScheduleFormat, TokenMap } from '@/types/schedule';

import {
  DAY_OF_MONTH_NODES,
  DAY_OF_WEEK_NODES,
  LAST_DAY_ONLY,
  STAR_OR_QUESTION,
} from '../v2/validator';
import { createScheduleParser, MonthToNumber, UnixLikeMacros, ZeroBasedDayToNumber } from './base';
import { decomposeSystemdTokens } from './systemd';
import { toZeroBasedDayOfWeek } from './weekday-lib';

function tokenizer(expr: string) {
  const tokens = Array.from(expr.trim().matchAll(/\S+/g), match => ({
    position: [match.index, match.index + match[0].length] as [number, number],
    value: match[0],
  }));

  if (tokens.length <= 5) {
    return {
      dayOfMonth: tokens[2],
      dayOfWeek: tokens[4],
      hour: tokens[1],
      minute: tokens[0],
      month: tokens[3],
    };
  }

  return {
    dayOfMonth: tokens[3],
    dayOfWeek: tokens[5],
    hour: tokens[2],
    minute: tokens[1],
    month: tokens[4],
    second: tokens[0],
  };
}

export const NodeParser = createScheduleParser({
  convert(tokens: TokenMap, raw: string, from: ScheduleFormat) {
    if (from === 'node' || (from === 'unix' && raw.trim() in UnixLikeMacros)) {
      return {
        tokens,
        value: raw,
      };
    }

    let seconds = tokens.second?.value;
    let minute = tokens.minute?.value;
    let hour = tokens.hour?.value;
    let dayOfMonth = tokens.dayOfMonth?.value;
    let month = tokens.month?.value;
    let dayOfWeek = tokens.dayOfWeek?.value;

    if (from === 'systemd') {
      const systemd = decomposeSystemdTokens(tokens);

      seconds = systemd.second;
      minute = systemd.minute;
      hour = systemd.hour;
      dayOfMonth = systemd.dayOfMonth;
      month = systemd.month;
      dayOfWeek = systemd.dayOfWeek;
    }

    const normalizedDayOfMonth = dayOfMonth === '?' ? '*' : (dayOfMonth ?? '*');

    let normalizedDayOfWeek = '*';
    if (dayOfWeek) {
      normalizedDayOfWeek = dayOfWeek === '?' ? '*' : dayOfWeek;

      if (from !== 'unix') {
        normalizedDayOfWeek = toZeroBasedDayOfWeek(normalizedDayOfWeek);
      }
    }

    let serialized = `${minute} ${hour} ${normalizedDayOfMonth} ${month} ${normalizedDayOfWeek}`;
    if (seconds) {
      serialized = `${seconds} ${serialized}`;
    }

    return {
      tokens: tokenizer(serialized),
      value: serialized,
    };
  },
  fieldOrder: ['second', 'minute', 'hour', 'dayOfMonth', 'month', 'dayOfWeek'],
  fields: {
    dayOfMonth: { allow: DAY_OF_MONTH_NODES, max: 31, min: 1, wildcardKinds: STAR_OR_QUESTION },
    // 7 is Sunday
    dayOfWeek: {
      aliases: ZeroBasedDayToNumber,
      allow: DAY_OF_WEEK_NODES,
      lastDayKinds: LAST_DAY_ONLY,
      max: 7,
      min: 0,
      wildcardKinds: STAR_OR_QUESTION,
    },
    hour: { max: 23, min: 0 },
    minute: { max: 59, min: 0 },
    month: { aliases: MonthToNumber, max: 12, min: 1 },
    second: { max: 59, min: 0, optional: true },
  },
  isDoWZeroBased: true,
  macros: UnixLikeMacros,
  tokenizer,
});
