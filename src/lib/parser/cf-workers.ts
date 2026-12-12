import type { ScheduleFormat, TokenMap } from '@/types/schedule';

import { DAY_OF_MONTH_NODES, DAY_OF_WEEK_NODES, LAST_DAY_ONLY } from '../v2/validator';
import { createScheduleParser, MonthToNumber, OneBasedDayToNumber, UnixLikeMacros } from './base';
import { decomposeSystemdTokens } from './systemd';
import { toOneBasedDayOfWeek } from './weekday-lib';

function tokenizer(expr: string): TokenMap {
  const tokens = Array.from(expr.trim().matchAll(/\S+/g), match => ({
    position: [match.index, match.index + match[0].length] as [number, number],
    value: match[0],
  }));

  return {
    dayOfMonth: tokens[2],
    dayOfWeek: tokens[4],
    hour: tokens[1],
    minute: tokens[0],
    month: tokens[3],
  };
}

export const CloudflareWorkersParser = createScheduleParser({
  convert(tokens: TokenMap, raw: string, from: ScheduleFormat) {
    if (from === 'cf-workers') {
      return {
        tokens,
        value: raw,
      };
    }

    if (['unix', 'node'].includes(from) && raw.trim() in UnixLikeMacros) {
      const actual = UnixLikeMacros[raw.trim()];
      return this.convert(tokenizer(actual), actual, 'unix');
    }

    let minute = tokens.minute?.value;
    let hour = tokens.hour?.value;
    let dayOfMonth = tokens.dayOfMonth?.value;
    let month = tokens.month?.value;
    let dayOfWeek = tokens.dayOfWeek?.value;

    if (from === 'systemd') {
      const systemd = decomposeSystemdTokens(tokens);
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

      if (['unix', 'node'].includes(from)) {
        normalizedDayOfWeek = toOneBasedDayOfWeek(normalizedDayOfWeek);
      }
    }

    const serialized = `${minute} ${hour} ${normalizedDayOfMonth} ${month} ${normalizedDayOfWeek}`;

    return {
      tokens: tokenizer(serialized),
      value: serialized,
    };
  },
  fieldOrder: ['minute', 'hour', 'dayOfMonth', 'month', 'dayOfWeek'],
  fields: {
    dayOfMonth: { allow: DAY_OF_MONTH_NODES, max: 31, min: 1 },
    dayOfWeek: {
      aliases: OneBasedDayToNumber,
      allow: DAY_OF_WEEK_NODES,
      lastDayKinds: LAST_DAY_ONLY,
      max: 7,
      min: 1,
    },
    hour: { max: 23, min: 0 },
    minute: { max: 59, min: 0 },
    month: { aliases: MonthToNumber, max: 12, min: 1 },
  },
  isDoWZeroBased: false,
  tokenizer,
});
