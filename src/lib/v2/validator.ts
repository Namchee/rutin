/**
 * Semantic validators for the lexed schedule AST.
 */
import type {
  AliasExpression,
  FieldExpression,
  FieldNode,
  NumericExpression,
  RangeExpression,
  StepExpression,
} from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

export type ValidationErrorReason = 'malformed' | 'missingRule' | 'outOfRange' | 'unsupported';

export interface ValidationError {
  field: FieldName;
  node: FieldNode;
  reason: ValidationErrorReason;
}

export interface FieldRule {
  allow?: ReadonlySet<FieldNode['type']>;
  max: number;
  min: number;
}

const BASE_NODES: ReadonlySet<FieldNode['type']> = new Set([
  'multi',
  'numeric',
  'range',
  'step',
  'wildcard',
]);

export const BaseFieldRules: Partial<Record<FieldName, FieldRule>> = {
  minute: { max: 59, min: 0 },
  second: { max: 59, min: 0 },
};

type NumericNode = AliasExpression | NumericExpression;

export function validateField(
  field: FieldName,
  node: FieldNode,
  rule: FieldRule,
): ValidationError[] {
  const errors: ValidationError[] = [];
  visit(field, node, rule, errors);

  return errors;
}

export function validate(
  expr: FieldExpression,
  rules: Partial<Record<FieldName, FieldRule>> = BaseFieldRules,
): ValidationError[] {
  const rule = rules[expr.field];

  // A field without a rule is a gap in the dialect definition, not a free pass.
  if (!rule) {
    return [{ field: expr.field, node: expr.expression, reason: 'missingRule' }];
  }

  return validateField(expr.field, expr.expression, rule);
}

function checkNumeric(
  field: FieldName,
  node: NumericNode,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  if (node.value < rule.min || node.value > rule.max) {
    errors.push({ field, node, reason: 'outOfRange' });
  }
}

function checkRange(
  field: FieldName,
  node: RangeExpression,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  checkNumeric(field, node.min, rule, errors);
  checkNumeric(field, node.max, rule, errors);

  if (node.min.value > node.max.value) {
    errors.push({ field, node, reason: 'malformed' });
  }
}

function checkStep(
  field: FieldName,
  node: StepExpression,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  visit(field, node.value, rule, errors);

  // A step of zero never advances, regardless of dialect.
  if (node.step.value <= 0) {
    errors.push({ field, node: node.step, reason: 'malformed' });
  }
}

function visit(
  field: FieldName,
  node: FieldNode,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  if (!BASE_NODES.has(node.type) && !rule.allow?.has(node.type)) {
    errors.push({ field, node, reason: 'unsupported' });
    return;
  }

  switch (node.type) {
    case 'wildcard':
      return;

    case 'alias':
    case 'numeric':
      checkNumeric(field, node, rule, errors);
      return;

    case 'range':
      checkRange(field, node, rule, errors);
      return;

    case 'step':
      checkStep(field, node, rule, errors);
      return;

    case 'multi':
      if (node.value.length === 0) {
        errors.push({ field, node, reason: 'malformed' });
        return;
      }

      for (const child of node.value) {
        visit(field, child, rule, errors);
      }
      return;

    case 'dayOfWeek':
      checkNumeric(field, node.dow, rule, errors);
      checkNumeric(field, node.nth, rule, errors);
      return;

    case 'lastDayOfWeek':
      checkNumeric(field, node.dow, rule, errors);
      return;

    case 'lastOffset':
      if (node.value.value < 0 || node.value.value >= rule.max) {
        errors.push({ field, node: node.value, reason: 'outOfRange' });
      }
      return;

    case 'nearestWeekday':
      checkNumeric(field, node.value, rule, errors);
      return;

    case 'lastDay':
    case 'macro':
      return;

    default:
      errors.push({ field, node, reason: 'unsupported' });
  }
}
