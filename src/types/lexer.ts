import type { FieldName } from './schedule';

export interface Expression {
  type: string;
  raw: string;
}

/**
 * A single field of a schedule, paired with its lexed expression tree.
 */
export interface FieldExpression {
  field: FieldName;
  expression: FieldNode;
}

// *, ?
export interface WildcardExpression extends Expression {
  type: 'wildcard';
  kind: '*' | '?';
}

// 1
export interface NumericExpression extends Expression {
  type: 'numeric';
  value: number;
}

// MON-FRI, JAN-DEC
export interface AliasExpression extends Expression {
  type: 'alias';
  value: number;
}

// 1-5
export interface RangeExpression extends Expression {
  type: 'range';
  min: NumericExpression;
  max: NumericExpression;
}

// */5, 5/10, 1-5/2
export interface StepExpression extends Expression {
  type: 'step';
  value: WildcardExpression | NumericExpression | RangeExpression;
  step: NumericExpression;
}

// 1,3,5
export interface MultiExpression extends Expression {
  type: 'multi';
  value: Exclude<FieldNode, MultiExpression>[];
}

// L, LW
export interface LastDayExpression extends Expression {
  type: 'lastDay';
  kind: 'day' | 'weekday';
}

// 15W, 5W
export interface LastWeekdayExpression extends Expression {
  type: 'nearestWeekday';
  value: NumericExpression;
}

// 6L
export interface LastDayOfWeekExpression extends Expression {
  type: 'lastDayOfWeek';
  dayOfWeek: NumericExpression;
}

// L-3
export interface LastOffsetExpression extends Expression {
  type: 'lastOffset';
  offset: NumericExpression;
}

// 5#3
export interface DayOfWeekExpression extends Expression {
  type: 'dayOfWeek';
  dayOfWeek: NumericExpression;
  nth: NumericExpression;
}

// @daily
export interface MacroExpression extends Expression {
  type: 'macro';
  value: string;
}

export type FieldNode =
  | WildcardExpression
  | NumericExpression
  | AliasExpression
  | RangeExpression
  | StepExpression
  | MultiExpression
  | LastDayExpression
  | LastWeekdayExpression
  | LastDayOfWeekExpression
  | LastOffsetExpression
  | DayOfWeekExpression;

export type AnyExpression = FieldNode | MacroExpression;
