/**
 * Collection of base validators.
 *
 * More detailed validators should be implemented in each dialect processor respectively.
 */

import type { FieldExpression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

type ValidatorFunction = (expr: FieldExpression) => boolean;

const FieldValidator: Record<Partial<FieldName>, ValidatorFunction> = {
  second: validateSecond,
};

function validateSecond(expr: FieldExpression): boolean {
  if (expr.expression.type === 'wildcard') {
    return true;
  }

  if (expr.expression.type === 'numeric') {
    return expr.expression.value >= 0 && expr.expression.value <= 59;
  }

  if (expr.expression.type === 'range') {
    return expr.expression.min.
  }
}

export function validate(expr: FieldExpression): boolean { }
