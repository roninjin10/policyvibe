export interface LowerInput {
  readonly fileName: string;
  readonly source: string;
}
export interface LowerDiagnostic {
  readonly line: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
  readonly message: string;
  readonly code?: string;
}
export interface Span {
  readonly line: number;
  readonly column: number;
  readonly length: number;
}
export interface Segment {
  readonly lowered: Span;
  readonly source: Span;
}
export interface LowerOutput {
  readonly code: string;
  readonly diagnostics: readonly LowerDiagnostic[];
  readonly segments: readonly Segment[];
}
export function lower(input: LowerInput): LowerOutput;
export function sourcePosition(
  segments: readonly Segment[],
  line: number,
  column: number,
): { line: number; column: number };
