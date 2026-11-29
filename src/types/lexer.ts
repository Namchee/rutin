import type { FieldName } from './schedule';

export interface Expression {
  field: FieldName;
  expression:
  | WildcardExpression
  | SingularExpression
  | MultiExpression
  | RangeExpression
  | StepExpression;
}

export type WildcardExpression = {
  type: 'wildcard';
};

// 1
export interface SingularExpression {
  type: 'singular';
  value: string;
}

// 1,3,5
export interface MultiExpression {
  type: 'multi';
  value: string[];
}

export interface RangeExpression {
  type: 'range';
  value: [string, string];
}

export interface StepExpression {
  type: 'step';
  value: [MultiExpression | SingularExpression | RangeExpression | WildcardExpression, string];
}
