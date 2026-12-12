/**
 * Expand a parsed expression into the set of numeric values it selects.
 *
 * This replaces the string re-parsing that used to live in `getNumericRange`:
 * the grammar is only ever understood by the parser, every other stage
 * consumes the AST.
 */

import type { FieldNode } from '@/types/lexer';

export interface NumericBounds {
  /** Inclusive upper bound of the field. */
  max: number;
  /** Inclusive lower bound of the field. */
  min: number;
}

function addRange(out: Set<number>, from: number, to: number): void {
  for (let value = from; value <= to; value++) {
    out.add(value);
  }
}

function collect(node: FieldNode, bounds: NumericBounds, out: Set<number>): boolean {
  switch (node.type) {
    case 'wildcard':
      addRange(out, bounds.min, bounds.max);

      return true;

    case 'alias':
    case 'numeric':
      out.add(node.value);

      return true;

    case 'range':
      addRange(out, node.min.value, node.max.value);

      return true;

    case 'step': {
      const step = node.step.value;
      // A zero step never advances.
      if (step <= 0) {
        return false;
      }

      // `*/n` walks the whole field, `a/n` walks from `a` upwards, and
      // `a-b/n` walks only inside the range.
      let from = bounds.min;
      let to = bounds.max;

      if (node.value.type === 'range') {
        from = node.value.min.value;
        to = node.value.max.value;
      } else if (node.value.type === 'numeric') {
        from = node.value.value;
      }

      for (let value = from; value <= to; value += step) {
        out.add(value);
      }

      return true;
    }

    case 'multi':
      return node.value.every(child => collect(child, bounds, out));

    default:
      // Day-of-month and day-of-week specials do not expand to a plain set of
      // numbers; the caller compiles them into matchers instead.
      return false;
  }
}

/**
 * Expand an expression into the sorted, de-duplicated values it selects.
 *
 * @param {FieldNode} node Parsed expression
 * @param {NumericBounds} bounds Bounds of the field the expression belongs to
 * @returns {number[] | undefined} Selected values, or `undefined` when the
 * expression does not expand to a plain numeric set (specials, macros, ...).
 */
export function expandValues(node: FieldNode, bounds: NumericBounds): number[] | undefined {
  const values = new Set<number>();

  if (!collect(node, bounds, values)) {
    return undefined;
  }

  return [...values].sort((a, b) => a - b);
}
