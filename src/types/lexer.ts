import type { FieldName } from './schedule';

export interface FieldExpression {
  field: FieldName;
  expression:
  | WildcardExpression
  | NumericExpression
  | MultiExpression
  | RangeExpression
  | StepExpression;
}

export interface Expression {
  type: string;
  raw: string;
}

export interface WildcardExpression extends Expression {
  type: 'wildcard';
};

// 1
export interface NumericExpression extends Expression {
  type: 'numeric';
  value: number;
}

// 1-5
export interface RangeExpression extends Expression {
  type: 'range';
  min: NumericExpression;
  max: NumericExpression;
}

// 1-5/2
export interface StepExpression extends Expression {
  type: 'step';
  value: NumericExpression | RangeExpression | WildcardExpression;
  step: NumericExpression;
}

// 1,3,5
export interface MultiExpression extends Expression {
  type: 'multi';
  value: (NumericExpression | RangeExpression | StepExpression)[];
}

// ?W
export interface WeekdayExpression extends Expression {
  type: 'weekday';
  value?: NumericExpression;
};

// P#S
export interface OccurenceExpression extends Expression {
  type: 'occurence';
  prefix?: NumericExpression;
  suffix?: NumericExpression;
}

// L, LW, ?L, L-?
export interface LastExpression extends Expression {
  type: 'last';
  prefix?: NumericExpression;
  offset?: NumericExpression;
}

export interface MacroExpression extends Expression {
  type: 'macro';
  value: string;
}
