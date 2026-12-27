import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("recorded measurements use the supported Node and locked compiler versions", () => {
  const load = (file) => JSON.parse(readFileSync(file, "utf8"));
  const metrics = load("docs/evidence/measurements.json");
  const minimum = load("package.json").engines.node.replace(/^>=/, "");
  assert.match(metrics.node, /^v\d+\.\d+\.\d+$/);
  assert.ok(
    metrics.node.slice(1).localeCompare(minimum, "en", { numeric: true }) >= 0,
    "Run npm run evidence on Node " + minimum + " or later",
  );
  const { packages } = load("package-lock.json");
  for (const name of ["vibelang", "vibelang-runtime", "typescript", "effect"]) {
    assert.equal(
      metrics.versions[name],
      packages["node_modules/" + name].version,
      "Run npm run evidence after updating " + name,
    );
  }
});
