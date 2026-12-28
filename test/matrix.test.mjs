import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "policyvibe-matrix-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function audit(cwd, ...args) {
  return spawnSync(
    process.execPath,
    [resolve("bin/policyvibe.mjs"), "audit-matrix", ...args],
    { cwd, encoding: "utf8" },
  );
}

test("audit-matrix reproduces the published billing and healthcare tables", (t) => {
  const out = workspace(t);
  const result = audit(
    process.cwd(),
    "--out-dir",
    out,
    "examples/billing.policy",
    "examples/healthcare.policy",
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    readFileSync(join(out, "matrix.md"), "utf8"),
    readFileSync("docs/evidence/matrix.md", "utf8"),
  );
});

test("exception reasons stay in one Markdown cell and retain their JSON value", (t) => {
  const dir = workspace(t);
  const reason = "Status | <ready>\npath\\name";
  writeFileSync(
    join(dir, "status.policy"),
    `tenant Tenant
action status() public unaudited reason ${JSON.stringify(reason)} { return "ready" }`,
  );
  const result = audit(dir, "status.policy");
  assert.equal(result.status, 0, result.stderr);
  const out = join(dir, ".policyvibe/audit");
  const json = JSON.parse(readFileSync(join(out, "matrix.json"), "utf8"));
  assert.equal(json.modules[0].actions[0].exceptionReason, reason);
  const rows = readFileSync(join(out, "matrix.md"), "utf8").split("\n");
  assert.ok(
    rows.includes(
      String.raw`| status | 2 | public | — | — | — | — | Status \| &lt;ready&gt; path\\name |`,
    ),
  );
});

test("one invalid input reports its location and prevents partial output", (t) => {
  const out = workspace(t);
  const result = audit(
    process.cwd(),
    "--out-dir",
    out,
    "examples/billing.policy",
    "test/fixtures/bad-missing-audited.policy",
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bad-missing-audited\.policy:5:1 - PV1002/);
  for (const file of ["matrix.md", "matrix.json"])
    assert.equal(existsSync(join(out, file)), false);
});
