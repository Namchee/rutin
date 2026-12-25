import type { Expression } from '@/types/lexer';
import type { FieldName } from '@/types/schedule';

function describeSecond() { }

function describeHour() { }

export function describe(expr: Partial<Record<FieldName, Expression>>) { }
