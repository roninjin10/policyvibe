// Shared VibeLang 0.0.16 dialect contract. Source: roninjin10/agentvibe/src/lowering.d.mts
// Lines and columns start at one. Columns and lengths count UTF-16 code units.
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
  readonly diagnostics: ReadonlyArray<LowerDiagnostic>;
  readonly segments: ReadonlyArray<Segment>;
}
export type Lower = (input: LowerInput) => LowerOutput;
