import type { Lower } from "../src/lowering.mjs";
import {
  lower,
  sourcePosition,
  type LowerInput,
  type LowerDiagnostic,
  type LowerOutput,
  type Span,
} from "policyvibe/lower";

const check: Lower = lower;
const input: LowerInput = { fileName: "a.policy", source: "const n = 1" };
const output: LowerOutput = lower(input);
const diagnostics: readonly LowerDiagnostic[] = output.diagnostics;
// @ts-expect-error the host must supply a file name
check({ source: "" });
const spans: readonly Span[] = output.segments.map((s) => s.source);
const mapped: { line: number; column: number } = sourcePosition(
  output.segments,
  1,
  1,
);
