/**
 * Semantic validation for the lexed schedule AST.
 */

import type { FieldNode } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';
import { parseExpression } from './expression';

export type ValidationErrorReason = 'malformed' | 'outOfRange' | 'unsupported';

export interface ValidationError {
  field: FieldName;
  node?: FieldNode;
  reason: ValidationErrorReason;
  token: string;
}

export type LastDayKind = 'day' | 'weekday';
export type WildcardKind = '*' | '?';

/**
 * Constraints a dialect imposes on a single field.
 *
 * `min` and `max` are inclusive bounds for `numeric` and `alias` nodes, and for
 * the numerics nested inside `range`, `step`, and `multi` expressions.
 */
export interface FieldRule {
  allow: ReadonlySet<FieldNode['type']>;
  lastDayKinds?: ReadonlySet<LastDayKind>;
  max: number;
  maxOccurrence?: number;
  min: number;
  wildcardKinds?: ReadonlySet<WildcardKind>;
}

/**
 * Node kinds that all field may express. Might be wrong? Revisit later.
 */
export const BASIC_NODES: ReadonlySet<FieldNode['type']> = new Set([
  'multi',
  'numeric',
  'range',
  'step',
  'wildcard',
]);

export const ONLY_STAR: ReadonlySet<WildcardKind> = new Set(['*']);
export const STAR_OR_QUESTION: ReadonlySet<WildcardKind> = new Set(['*', '?']);

/** `L`, `LW`, `15W`, `L-3` */
export const DAY_OF_MONTH_NODES: ReadonlySet<FieldNode['type']> = new Set([
  ...BASIC_NODES,
  'lastDay',
  'lastOffset',
  'nearestWeekday',
]);

/** `1L`, `5#3`, `L`, `L-3` */
export const DAY_OF_WEEK_NODES: ReadonlySet<FieldNode['type']> = new Set([
  ...BASIC_NODES,
  'dayOfWeek',
  'lastDay',
  'lastDayOfWeek',
  'lastOffset',
]);

export const LAST_DAY_ONLY: ReadonlySet<LastDayKind> = new Set(['day']);
const BOTH_LAST_DAY_KINDS: ReadonlySet<LastDayKind> = new Set(['day', 'weekday']);
const DEFAULT_MAX_OCCURRENCE = 5;

/**
 * Check a single parsed node against a dialect's rule.
 *
 * @param {FieldName} field Field the node belongs to
 * @param {FieldNode} node Parsed root node of the field expression
 * @param {FieldRule} rule Constraints the dialect imposes on the field
 * @returns {ValidationError[]} Every violation found. Empty means valid.
 */
export function validateField(
  field: FieldName,
  node: FieldNode,
  rule: FieldRule,
): ValidationError[] {
  const errors: ValidationError[] = [];
  visit(field, node, rule, errors);

  return errors;
}

/**
 * Parse and validate a raw field token.
 *
 * @param {FieldName} field Field the token belongs to
 * @param {string} token Raw token, aliases already substituted
 * @param {FieldRule} rule Constraints the dialect imposes on the field
 * @returns {ValidationError[]} Every violation found. Empty means valid.
 */
export function validateToken(field: FieldName, token: string, rule: FieldRule): ValidationError[] {
  const node = parseExpression(token);

  if (!node) {
    return [{ field, reason: 'malformed', token }];
  }

  return validateField(field, node, rule);
}

function fail(
  field: FieldName,
  node: FieldNode,
  reason: ValidationErrorReason,
  errors: ValidationError[],
): void {
  errors.push({ field, node, reason, token: node.raw });
}

function checkNumeric(
  field: FieldName,
  node: FieldNode,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  if (node.type !== 'alias' && node.type !== 'numeric') {
    return;
  }

  if (node.value < rule.min || node.value > rule.max) {
    fail(field, node, 'outOfRange', errors);
  }
}

function checkRange(
  field: FieldName,
  node: Extract<FieldNode, { type: 'range' }>,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  checkNumeric(field, node.min, rule, errors);
  checkNumeric(field, node.max, rule, errors);

  // Descending ranges are not a cross-dialect concept. Dialects that support
  // wraparound (e.g. Quartz `FRI-MON`) have to model it explicitly.
  if (node.min.value > node.max.value) {
    fail(field, node, 'malformed', errors);
  }
}

function checkStep(
  field: FieldName,
  node: Extract<FieldNode, { type: 'step' }>,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  visit(field, node.value, rule, errors);

  // Step doesn't allow `?` wildcard
  if (node.value.type === 'wildcard' && node.value.kind === '?') {
    fail(field, node, 'malformed', errors);
  }

  // /0.
  if (node.step.value <= 0) {
    fail(field, node.step, 'malformed', errors);
  }
}

function visit(
  field: FieldName,
  node: FieldNode,
  rule: FieldRule,
  errors: ValidationError[],
): void {
  if (!rule.allow.has(node.type)) {
    fail(field, node, 'unsupported', errors);

    return;
  }

  switch (node.type) {
    case 'wildcard':
      if (!(rule.wildcardKinds ?? ONLY_STAR).has(node.kind)) {
        fail(field, node, 'unsupported', errors);
      }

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
        fail(field, node, 'malformed', errors);

        return;
      }

      for (const child of node.value) {
        visit(field, child, rule, errors);
      }

      return;

    case 'nearestWeekday': // 15W
      checkNumeric(field, node.value, rule, errors);

      return;

    case 'lastDay':
      if (!(rule.lastDayKinds ?? BOTH_LAST_DAY_KINDS).has(node.kind)) {
        fail(field, node, 'unsupported', errors);
      }

      return;

    case 'lastDayOfWeek': // 6L
      checkNumeric(field, node.dow, rule, errors);

      return;

    case 'lastOffset': // L-3
      // Prevents last from being negative
      if (node.value.value < 0 || node.value.value >= rule.max) {
        fail(field, node.value, 'outOfRange', errors);
      }

      return;

    case 'dayOfWeek': // 5#3
      checkNumeric(field, node.dow, rule, errors);

      if (node.nth.value < 1 || node.nth.value > (rule.maxOccurrence ?? DEFAULT_MAX_OCCURRENCE)) {
        fail(field, node.nth, 'outOfRange', errors);
      }

      return;

    case 'macro':
      return;

    default:
      fail(field, node, 'unsupported', errors);
  }
}
