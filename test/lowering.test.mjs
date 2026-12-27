import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { lower } from "policyvibe/lower";

const fileName = "shared.policy";
const lines = [
  'export const label = "東京 💬";',
  "export const n = label.length;",
];

test("shared lowering declarations match the pinned AgentVibe source", () => {
  const source = readFileSync(
    new URL("../src/lowering.d.mts", import.meta.url),
  );
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    "f355e10e579334cb81a810b11d52ce3bc04f50f8bf362698e023dfa45f8c4390",
  );
});

test("multiline text keeps its UTF-16 source and output spans", () => {
  const source = lines.join("\n");
  const output = lower({ fileName, source });
  assert.equal(output.code, source);
  assert.deepEqual(output.diagnostics, []);
  assert.deepEqual(
    output.segments,
    lines.map((line, index) => {
      const span = { line: index + 1, column: 1, length: line.length };
      return { source: span, lowered: span };
    }),
  );
});

test("invalid syntax retains the dialect diagnostic and line", () => {
  const source = lines[0] + "\nsink Broken";
  const output = lower({ fileName, source });
  assert.equal(output.diagnostics[0].code, "PV0001");
  assert.equal(output.diagnostics[0].line, 2);
  assert.ok(output.diagnostics[0].message);
  assert.equal(output.code, "");
  assert.deepEqual(output.segments, []);
});
