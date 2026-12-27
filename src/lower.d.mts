import type { LowerInput, LowerOutput, Segment } from "./lowering.mjs";
export type {
  LowerInput,
  LowerDiagnostic,
  Span,
  Segment,
  LowerOutput,
} from "./lowering.mjs";
export function lower(input: LowerInput): LowerOutput;
export function sourcePosition(
  segments: readonly Segment[],
  line: number,
  column: number,
): { line: number; column: number };
