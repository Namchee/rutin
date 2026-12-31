import type { Temporal } from 'temporal-polyfill/full';
import type { FieldName, NormalizedSchedule, ScheduleFormat, TokenMap } from '@/types/schedule';
import type { DescriptorSegment } from '../descriptor';

interface BaseValidationResult {
  normal: boolean;
  tokens: TokenMap;
}

interface ValidSchedule extends BaseValidationResult {
  status: 'valid';
  generator: Generator<Temporal.PlainDateTime, unknown, unknown>;
  descriptor: DescriptorSegment[];
}

interface IncompleteSchedule extends BaseValidationResult {
  status: 'incomplete';
  error: FieldName[];
}

interface InvalidSchedule extends BaseValidationResult {
  status: 'invalid';
  error: FieldName[];
}

export type ValidationResult = ValidSchedule | IncompleteSchedule | InvalidSchedule;

export interface ScheduleParser {
  convert: (tokens: TokenMap, raw: string, from: ScheduleFormat) => NormalizedSchedule;
  // getCurrentToken: (expr: string) => FieldName;
  process: (expr: string) => ValidationResult;
  normalize: (expr: string) => NormalizedSchedule;
}
