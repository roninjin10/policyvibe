import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { lower } from "../src/lower.mjs";

test("the documented .policy examples lower to VibeLang without diagnostics", () => {
  const examples = readdirSync("examples").filter((name) =>
    name.endsWith(".policy"),
  );
  const guide = readFileSync("README.md", "utf8");
  for (const file of ["billing.policy", "healthcare.policy"]) {
    assert.ok(guide.includes(file), "missing README example " + file);
    assert.ok(examples.includes(file), "missing example file " + file);
  }
  for (const name of examples) {
    const fileName = "examples/" + name;
    const source = readFileSync(fileName, "utf8");
    const result = lower({ fileName, source });
    assert.deepEqual(result.diagnostics, [], fileName);
    assert.ok(result.code.trim(), fileName);
    assert.notEqual(result.code, source, fileName);
  }
});

test("Docs: An action must declare a required role or public access. The compiler reports `PV1001`.", () => {
  const fileName = "test/fixtures/bad-missing-requires.policy";
  const source = readFileSync(fileName, "utf8");
  const { diagnostics } = lower({ fileName, source });
  assert.ok(
    diagnostics.some((d) => d.code === "PV1001" && d.line === 5),
    JSON.stringify(diagnostics),
  );
});
