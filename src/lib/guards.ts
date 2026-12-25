import type {
  AliasExpression,
  DOWExpression,
  LastDayExpression,
  LastDOWExpression,
  LastOffsetExpression,
  MacroExpression,
  MultiExpression,
  NearestWeekdayExpression,
  NumericExpression,
  RangeExpression,
  StepExpression,
  WildcardExpression,
} from '@/types/lexer';

function hasType<T extends string>(value: unknown, type: T): value is { type: T } {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === type;
}

export function isWildcardExpression(value: unknown): value is WildcardExpression {
  return hasType(value, 'wildcard');
}

export function isNumericExpression(value: unknown): value is NumericExpression {
  return hasType(value, 'numeric');
}

export function isAliasExpression(value: unknown): value is AliasExpression {
  return hasType(value, 'alias');
}

export function isRangeExpression(value: unknown): value is RangeExpression {
  return hasType(value, 'range');
}

export function isStepExpression(value: unknown): value is StepExpression {
  return hasType(value, 'step');
}

export function isMultiExpression(value: unknown): value is MultiExpression {
  return hasType(value, 'multi');
}

export function isLastDayExpression(value: unknown): value is LastDayExpression {
  return hasType(value, 'lastDay');
}

export function isNearestWeekdayExpression(value: unknown): value is NearestWeekdayExpression {
  return hasType(value, 'nearestWeekday');
}

export function isLastDOWExpression(value: unknown): value is LastDOWExpression {
  return hasType(value, 'lastDayOfWeek');
}

export function isLastOffsetExpression(value: unknown): value is LastOffsetExpression {
  return hasType(value, 'lastOffset');
}

export function isDOWExpression(value: unknown): value is DOWExpression {
  return hasType(value, 'dayOfWeek');
}

export function isMacroExpression(value: unknown): value is MacroExpression {
  return hasType(value, 'macro');
}
