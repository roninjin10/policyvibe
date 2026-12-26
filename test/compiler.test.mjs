import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync as read,
  mkdtempSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { lower, sourcePosition } from "policyvibe/lower";
import { inspect } from "../src/lower.mjs";

const run = (...args) =>
  spawnSync(process.execPath, ["bin/policyvibe.mjs", ...args], {
    encoding: "utf8",
  });
const load = (s) => lower({ fileName: "sample.policy", source: s });
for (const name of ["billing", "healthcare"])
  test("VIP-84 copied spans reconstruct original text in " + name, () => {
    const source = read("examples/" + name + ".policy", "utf8");
    const result = load(source),
      original = source.split("\n"),
      lowered = result.code.split("\n");
    assert.deepEqual(result.diagnostics, []);
    assert.equal(lowered.length, original.length);
    for (const { source: s, lowered: l } of result.segments) {
      assert.equal(l.line, s.line);
      assert.equal(
        lowered[l.line - 1].slice(l.column - 1, l.column - 1 + l.length),
        original[s.line - 1].slice(s.column - 1, s.column - 1 + s.length),
      );
      assert.deepEqual(sourcePosition(result.segments, l.line, l.column), {
        line: s.line,
        column: s.column,
      });
    }
    assert.deepEqual(result, load(source));
  });
test("ordinary Vibe syntax and contextual identifiers survive byte-for-byte", () => {
  const source = [
    'import { Option } from "effect"',
    "export brand Size = number where (n) => n > 0",
    "schema Box { size: Size }",
    "error Empty {}",
    "service Flag: { ok: boolean } {}",
    "/*",
    "action hidden() {",
    "} */",
    "effect function read(action: number) {",
    "  const entity = { role: action }",
    "  return match (entity.role) { when 0: false; default: true; }",
    "}",
    "const text = `",
    "role Never",
    "`",
    "const braces = /[{}]/g",
    "",
  ].join("\r\n");
  assert.deepEqual(load(source).diagnostics, []);
  assert.equal(load(source).code, source);
});
const expected = JSON.parse(read("test/rejections.json"));
for (const [name, { code, line, column }] of Object.entries(expected))
  test("compiler rejects " + name + " at original position", () => {
    const file = "test/fixtures/bad-" + name + ".policy";
    if (code.startsWith("PV")) {
      const r = lower({ fileName: file, source: read(file, "utf8") });
      assert.equal(r.code, "");
      assert.ok(
        r.diagnostics.some(
          (d) => d.code === code && d.line === line && d.column === column,
        ),
        JSON.stringify(r.diagnostics),
      );
    } else {
      const r = run("check", file);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(file + ":" + line + ":" + column), r.stderr);
      assert.ok(r.stderr.includes(code), r.stderr);
    }
  });
test("the matrix includes transitive permissions and scoped targets", () => {
  const m = inspect({
    fileName: "billing.policy",
    source: read("examples/billing.policy", "utf8"),
  }).matrix;
  assert.deepEqual(m.actions[0].acceptedRoles, ["BillingRefund", "Admin"]);
  assert.deepEqual(m.actions[0].tenantParameters, ["invoice"]);
  assert.deepEqual(m.actions[0].auditPhases, ["before", "after"]);
  assert.equal(
    m.entities[0].fields.find((f) => f.name === "cardToken").classification,
    "secret",
  );
  assert.equal(m.redactors[0].from, "pii");
});
test("role cycles and duplicate policy clauses are rejected", () => {
  assert.ok(
    load("role A inherits B\nrole B inherits A").diagnostics.some(
      (d) => d.code === "PV1003",
    ),
  );
  assert.ok(
    load(
      'action who() public public unaudited reason "test" {}',
    ).diagnostics.some((d) => d.code === "PV0001"),
  );
});
test("declared sink accepts wrapped PII, rejects wrapped secrets", () => {
  const header =
    'entity Row scoped by tenant { @pii email: string; @secret key: string }\nsink Vault.write allows @pii\naction store(row: Row) public audited as "archive.store" {\n';
  assert.deepEqual(
    load(header + "  Vault.write(row.email)\n}").diagnostics,
    [],
  );
  assert.ok(
    load(header + "  Vault.write(row.key)\n}").diagnostics.some(
      (d) => d.code === "PV2001",
    ),
  );
});
test("Vibe checks a refined scalar, loop, effect handler and match over classified records", () => {
  const r = run("check", "test/fixtures/good-composition.policy");
  assert.equal(r.status, 0, r.stderr);
});
test("classification survives alternate match results and loader aliases are rejected", () => {
  const start =
    'entity Meter scoped by tenant { @pii owner: string; mode: string }\naction read(meter: Meter) public audited as "read" {\n';
  assert.ok(
    load(
      start +
        ' return match (meter.mode) { when "open": meter.owner; default: "closed"; }\n}',
    ).diagnostics.some((d) => d.code === "PV2001"),
  );
  assert.ok(
    load(
      start + " const get = loadMeter\n return meter.id\n}",
    ).diagnostics.some((d) => d.code === "PV1004"),
  );
});
test("relative imports resolve and compilation preserves an existing sibling", () => {
  const dir = mkdtempSync("pv-imports-");
  try {
    const library = dir + "/rate.policy",
      client = dir + "/client.policy";
    writeFileSync(library, "export function double(n:number) { return n*2 }\n");
    writeFileSync(
      client,
      'import {double} from "./rate.policy.vibe"\naction quote(n:number) public unaudited reason "public formula" { return double(n) }\n',
    );
    const r = run("check", library, client);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(library + ".vibe"), false);
    writeFileSync(client + ".vibe", "owned by the application");
    assert.equal(run("check", library, client).status, 1);
    assert.equal(read(client + ".vibe", "utf8"), "owned by the application");
    assert.equal(existsSync(library + ".vibe"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lowering a CRLF policy preserves its source line count", () => {
  const source = read("examples/billing.policy", "utf8").replace(
    /\r?\n/g,
    "\r\n",
  );
  const result = load(source);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.code.split("\n").length, source.split("\n").length);
});
